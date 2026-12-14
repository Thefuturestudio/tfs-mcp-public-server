"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MAX_QUERY_LENGTH = 512;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for", "from",
  "how", "i", "in", "is", "it", "my", "of", "on", "or", "our", "that", "the", "their",
  "this", "to", "we", "what", "when", "where", "which", "who", "with", "you", "your",
  "al", "como", "con", "cual", "de", "del", "el", "en", "es", "la", "las", "lo", "los",
  "para", "por", "que", "se", "su", "un", "una", "unas", "unos", "y",
]);

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function tokenize(value) {
  const tokens = normalizeText(value).match(/[a-z0-9]+/g) || [];
  const filtered = tokens.filter((t) => t.length > 1 && !STOP_WORDS.has(t));
  return filtered.length ? filtered : tokens;
}

function termRoot(term) {
  if (term.length >= 6 && term.endsWith("es")) return term.slice(0, -2);
  if (term.length >= 5 && term.endsWith("s")) return term.slice(0, -1);
  return term;
}

function loadJson(relativePath, fallback) {
  const fullPath = path.join(__dirname, "..", relativePath);
  if (!fs.existsSync(fullPath)) return fallback;
  return JSON.parse(fs.readFileSync(fullPath, "utf8"));
}

function scoreChunk(chunkText, queryNorm, terms, idfMap) {
  const norm = normalizeText(chunkText);
  let score = 0;
  if (queryNorm.length >= 4 && norm.includes(queryNorm)) score += 6;
  for (const term of terms) {
    const weight = idfMap.get(term) || 1;
    const root = termRoot(term);
    if (norm.includes(term) || (root !== term && norm.includes(root))) {
      score += 1.8 * weight;
      const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = norm.match(new RegExp(`\\b${escaped}[a-z]*\\b`, "g"));
      if (matches) score += Math.min(matches.length, 4) * 0.9 * weight;
    }
  }
  return score;
}

function searchIndex(index, rawQuery, options = {}) {
  const query = String(rawQuery || "").trim().slice(0, MAX_QUERY_LENGTH);
  const limit = Math.max(1, Math.min(10, Number.parseInt(options.limit, 10) || 5));
  const langFilter = options.lang ? String(options.lang).trim().toLowerCase() : "";
  const documents = Array.isArray(index && index.documents) ? index.documents : [];
  const queryNorm = normalizeText(query);
  const querySlug = queryNorm.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const terms = [...new Set(tokenize(query))];

  if (!query || terms.length === 0) {
    return { query, totalMatches: 0, results: [] };
  }

  const df = new Map();
  for (const term of terms) {
    const root = termRoot(term);
    let count = 0;
    for (const doc of documents) {
      const hay = normalizeText(
        `${doc.path} ${doc.title} ${doc.description} ${(doc.headings || []).join(" ")} ${(doc.chunks || []).join(" ")}`
      );
      if (hay.includes(term) || (root !== term && hay.includes(root))) count += 1;
    }
    df.set(term, count);
  }

  const idfMap = new Map();
  for (const term of terms) {
    idfMap.set(term, 1 + Math.log((documents.length + 1) / ((df.get(term) || 0) + 1)));
  }

  const scored = [];
  for (const doc of documents) {
    if (langFilter && doc.lang !== langFilter) continue;

    const titleNorm = normalizeText(doc.title);
    const descNorm = normalizeText(doc.description);
    const pathNorm = normalizeText(doc.path);
    const pathSlug = pathNorm.replace(/^\/|\/$/g, "");
    const pathTokens = pathSlug.split(/[^a-z0-9]+/).filter(Boolean);
    const headingsNorm = normalizeText((doc.headings || []).join(" "));

    let docScore = 0;
    let matchedTerms = 0;

    if (querySlug.length >= 4) {
      if (pathSlug === querySlug || pathSlug.endsWith(`/${querySlug}`)) docScore += 36;
      else if (pathTokens.includes(querySlug)) docScore += 22;
      else if (pathNorm.includes(querySlug)) docScore += 14;
    }
    if (queryNorm.length >= 4) {
      if (titleNorm.includes(queryNorm)) docScore += 14;
      if (descNorm.includes(queryNorm)) docScore += 8;
      if (headingsNorm.includes(queryNorm)) docScore += 8;
    }

    for (const term of terms) {
      const weight = idfMap.get(term) || 1;
      const root = termRoot(term);
      let termHit = false;
      const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const stemRe = new RegExp(`\\b${escaped}[a-z]*\\b`);

      if (pathTokens.includes(term) || pathTokens.some((tok) => tok === root || tok.startsWith(root))) {
        docScore += 6.5 * weight;
        termHit = true;
      } else if (pathNorm.includes(term)) {
        docScore += 3.5 * weight;
        termHit = true;
      }

      if (stemRe.test(titleNorm)) { docScore += 6 * weight; termHit = true; }
      else if (titleNorm.includes(term)) { docScore += 3.5 * weight; termHit = true; }

      if (stemRe.test(descNorm)) { docScore += 3.5 * weight; termHit = true; }
      else if (descNorm.includes(term)) { docScore += 2 * weight; termHit = true; }

      if (stemRe.test(headingsNorm)) { docScore += 3.5 * weight; termHit = true; }
      else if (headingsNorm.includes(term)) { docScore += 1.5 * weight; termHit = true; }

      if (termHit) matchedTerms += 1;
    }

    let bestChunk = (doc.chunks && doc.chunks[0]) || "";
    let bestChunkScore = 0;
    for (const chunk of doc.chunks || []) {
      const cScore = scoreChunk(chunk, queryNorm, terms, idfMap);
      if (cScore > bestChunkScore) {
        bestChunkScore = cScore;
        bestChunk = chunk;
      }
    }

    const totalRaw = docScore + bestChunkScore;
    if (totalRaw <= 0) continue;

    const coverageBoost = 1 + (matchedTerms / terms.length) * 0.6;
    scored.push({
      path: doc.path,
      url: doc.url,
      lang: doc.lang,
      title: doc.title,
      description: doc.description,
      snippet: bestChunk,
      rawScore: totalRaw * coverageBoost,
    });
  }

  scored.sort((a, b) => b.rawScore - a.rawScore || a.path.localeCompare(b.path));
  const topScore = scored.length ? scored[0].rawScore : 1;

  return {
    query,
    totalMatches: scored.length,
    results: scored.slice(0, limit).map((item) => ({
      path: item.path,
      url: item.url,
      lang: item.lang,
      title: item.title,
      description: item.description,
      snippet: item.snippet,
      score: Number((item.rawScore / topScore).toFixed(3)),
    })),
  };
}

function formatSearchMarkdown(searchResult) {
  if (!searchResult.results.length) {
    return `# Search Results for "${searchResult.query}"\n\nNo matching public pages were found.\n`;
  }
  const lines = [
    `# Search Results for "${searchResult.query}"`,
    "",
    `Matched **${searchResult.totalMatches}** page(s); showing top **${searchResult.results.length}**.`,
    "",
  ];
  for (const item of searchResult.results) {
    lines.push(`## [${item.title}](${item.url})`);
    lines.push(`- **URL:** ${item.url}`);
    lines.push(`- **Language:** ${item.lang} | **Relevance:** ${item.score}`);
    if (item.description) lines.push(`- **Summary:** ${item.description}`);
    if (item.snippet) lines.push("", `> ${item.snippet}`);
    lines.push("");
  }
  return lines.join("\n");
}

module.exports = {
  loadJson,
  normalizeText,
  tokenize,
  searchIndex,
  formatSearchMarkdown,
};
