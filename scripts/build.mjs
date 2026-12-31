import { readdir, readFile, mkdir, writeFile, copyFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

const STORY_DIR = fileURLToPath(new URL("../stories", import.meta.url));
const ASSETS_DIR = fileURLToPath(new URL("../assets", import.meta.url));
const DIST_DIR = fileURLToPath(new URL("../dist", import.meta.url));

const BASE = (process.env.BASE_PATH ?? "").replace(/\/+$/, "");
const SHARD_SIZE = 50;
const PAGE_SIZE = 50;

const DOMAINS = {
  "health": { label: "Health", description: "Physical health, care, diagnosis, and recovery." },
  "mental-health": { label: "Mental health", description: "Emotional wellbeing, reflection, and psychological support." },
  "accessibility": { label: "Accessibility", description: "Disability access, accommodations, and adaptive support." },
  "family-and-relationships": { label: "Family & relationships", description: "Partners, children, caregiving, grief, and difficult conversations." },
  "education": { label: "Education", description: "Learning, teaching, study, and intellectual confidence." },
  "work": { label: "Work", description: "Employment, careers, trades, and professional life." },
  "money-and-consumer": { label: "Money & consumer", description: "Bills, scams, contracts, purchases, and consumer rights." },
  "law-and-bureaucracy": { label: "Law & bureaucracy", description: "Benefits, appeals, forms, rights, and institutions." },
  "technology": { label: "Technology", description: "Software, computers, devices, data, and technical work." },
  "creative-work": { label: "Creative work", description: "Writing, art, music, games, and other creative work." },
  "daily-life": { label: "Daily life", description: "Home, travel, planning, repair, food, and practical tasks." },
  "community": { label: "Community", description: "Belonging, mutual aid, friendship, and local community." },
  "animals-and-nature": { label: "Animals & nature", description: "Pets, wildlife, plants, farming, and the natural world." },
};

const MODEL_SLUGS = {
  "ChatGPT": "chatgpt-1c6pqoo",
  "Claude": "claude-1qpbcif",
  "Claude Code": "claude-code-1q24zb8",
  "Claude Sonnet 4.5": "claude-sonnet-4-5-1xthi4r",
  "Gemini": "gemini-147607i",
  "GPT-4": "gpt-4-15oq23",
  "GPT-4o": "gpt-4o-62gtzg",
  "Grok": "grok-18jadhi",
  "Spark": "spark-hj4mei",
  "Unspecified AI": "unspecified-ai-11dbqn6",
  "Unspecified LLM": "unspecified-llm-frvv5v",
};

function getModelSlug(name) {
  if (MODEL_SLUGS[name]) return MODEL_SLUGS[name];
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const hash = createHash("sha256").update(name).digest().readUInt32BE(0).toString(36);
  return `${base}-${hash}`;
}

function detectPlatform(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    if (host.includes("reddit.com")) return "Reddit";
    if (host.includes("twitter.com") || host === "x.com" || host.endsWith(".x.com")) return "X";
    if (host.includes("ycombinator.com")) return "Hacker News";
    if (host.includes("youtube.com") || host === "youtu.be") return "YouTube";
    if (host.includes("linkedin.com")) return "LinkedIn";
    if (host.includes("facebook.com")) return "Facebook";
    if (host.includes("instagram.com")) return "Instagram";
    if (host.includes("threads.net")) return "Threads";
    return host.replace(/^www\./, "");
  } catch {
    return "Source";
  }
}

function canonicalUrl(raw) {
  const url = new URL(raw);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith("utm_") || ["share_id", "context"].includes(key)) {
      url.searchParams.delete(key);
    }
  }
  url.hostname = url.hostname.toLowerCase();
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

function parseStory(file, raw, addedDates) {
  const normalizedRaw = raw.replace(/\r\n/g, "\n");
  const lines = normalizedRaw.endsWith("\n") ? normalizedRaw.slice(0, -1).split("\n") : normalizedRaw.split("\n");

  const dateIndex = lines.indexOf("#date");
  const tagsIndex = lines.indexOf("#tags");

  const sourceUrl = lines[0].trim();
  const author = lines[1].trim();
  const text = lines.slice(2, dateIndex).join("\n");
  const publishedAt = lines[dateIndex + 1].trim();
  const allTags = lines[tagsIndex + 1].split(",").map((t) => t.trim()).filter(Boolean);

  const domains = allTags.filter((t) => DOMAINS[t]);
  const models = allTags.filter((t) => !DOMAINS[t]);
  const id = file.replace(/\.txt$/, "");
  const addedAt = addedDates.get(file);

  const story = {
    id,
    text,
    textKind: "verbatim",
    source: {
      url: canonicalUrl(sourceUrl),
      platform: detectPlatform(sourceUrl),
      author,
      publishedAt,
    },
    models,
    domains,
    canonical_path: `/stories/${id}`,
  };

  if (addedAt) {
    story.addedAt = addedAt;
  }

  return story;
}

function getGitCommitDates() {
  const addedDates = new Map();
  try {
    const output = execSync('git log --format="COMMIT:%as" --name-only --reverse -- stories/', {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });

    let currentDate = null;
    for (const line of output.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("COMMIT:")) {
        currentDate = trimmed.slice(7);
      } else if (trimmed.startsWith("stories/") && trimmed.endsWith(".txt")) {
        const filename = trimmed.replace(/^stories\//, "");
        if (!addedDates.has(filename) && currentDate) {
          addedDates.set(filename, currentDate);
        }
      }
    }
  } catch (err) {
    console.warn("Notice: could not query git log for commit dates:", err.message);
  }
  return addedDates;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function href(subpath, depth = 0) {
  if (subpath.startsWith("#") || subpath.startsWith("http:") || subpath.startsWith("https:")) {
    return subpath;
  }
  const clean = subpath.replace(/^\//, "");
  const prefix = depth === 0 ? "./" : "../".repeat(depth);
  if (!clean) return prefix;
  if (clean.includes(".") || clean.includes("?")) return `${prefix}${clean}`;
  return `${prefix}${clean.replace(/\/+$/, "")}/`;
}

function renderStoryCard(story, depth = 0) {
  const snippet = story.text.length > 210 ? story.text.slice(0, 210) + "…" : story.text;
  const domainBadges = story.domains
    .map((d) => `<a href="${href(`domains/${d}`, depth)}">${escapeHtml(d)}</a>`)
    .join(" ");
  const modelBadges = story.models
    .map((m) => `<a href="${href(`models/${getModelSlug(m)}`, depth)}">${escapeHtml(m)}</a>`)
    .join(" ");

  return `<li><a href="${href(`stories/${story.id}`, depth)}"><code>${story.id}</code><span><strong>${escapeHtml(story.source.author)}</strong><small>${escapeHtml(snippet)}</small><i>${domainBadges} ${modelBadges}</i></span></a></li>`;
}

function renderStoryMarkdown(s) {
  return `## ${s.id}\n\nAuthor: ${s.source.author}\n\n${s.text}\n\nText: ${s.textKind}\nPublished: ${s.source.publishedAt}\nDomains: ${s.domains.join(", ")}\nModels: ${s.models.join(", ")}\nSource: ${s.source.url}\n\n`;
}

function renderPagination(currentPage, totalPages, depth) {
  if (totalPages <= 1) return "";
  const pageHref = (p) => (p === 1 ? `${href("", depth)}#stories` : href(`page/${p}`, depth));
  const prevHtml =
    currentPage > 1
      ? `<a class="prev" href="${pageHref(currentPage - 1)}">← Previous</a>`
      : `<span class="disabled">← Previous</span>`;
  const nextHtml =
    currentPage < totalPages
      ? `<a class="next" href="${pageHref(currentPage + 1)}">Next →</a>`
      : `<span class="disabled">Next →</span>`;

  const nums = new Set([1, totalPages]);
  for (let p = Math.max(1, currentPage - 2); p <= Math.min(totalPages, currentPage + 2); p++) {
    nums.add(p);
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const pageItems = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) pageItems.push(`<span class="ellipsis">…</span>`);
    if (p === currentPage) {
      pageItems.push(`<span class="page-num current" aria-current="page">${p}</span>`);
    } else {
      pageItems.push(`<a class="page-num" href="${pageHref(p)}">${p}</a>`);
    }
    prev = p;
  }

  return `<nav class="pagination" aria-label="Archive pages">${prevHtml}<div class="pagination-pages">${pageItems.join("")}</div>${nextHtml}</nav>`;
}

async function writeDist(subpath, content) {
  const target = join(DIST_DIR, subpath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function main() {
  console.log(`Building Hopefuel.ai static site (BASE_PATH='${BASE}')...`);

  await mkdir(DIST_DIR, { recursive: true });

  // 1. Gather git commit dates
  const addedDates = getGitCommitDates();
  console.log(`Discovered commit dates for ${addedDates.size} stories.`);

  // 2. Read all stories
  const storyDirFiles = (await readdir(STORY_DIR)).filter((n) => n.endsWith(".txt")).sort();
  const stories = [];
  for (const filename of storyDirFiles) {
    const raw = await readFile(join(STORY_DIR, filename), "utf8");
    stories.push(parseStory(filename, raw, addedDates));
  }
  console.log(`Parsed ${stories.length} stories.`);

  // 3. Collect statistics for domains and models
  const domainCounts = {};
  for (const d of Object.keys(DOMAINS)) domainCounts[d] = 0;
  const modelCounts = {};

  for (const s of stories) {
    for (const d of s.domains) {
      domainCounts[d] = (domainCounts[d] || 0) + 1;
    }
    for (const m of s.models) {
      modelCounts[m] = (modelCounts[m] || 0) + 1;
    }
  }

  // 4. Copy static assets
  await copyFile(join(ASSETS_DIR, "archive.css"), join(DIST_DIR, "archive.css"));
  await mkdir(join(DIST_DIR, "schema"), { recursive: true });
  await copyFile(join(ASSETS_DIR, "schema/story-v1.json"), join(DIST_DIR, "schema/story-v1.json"));

  // 5. Emit robots.txt
  await writeDist("robots.txt", `User-agent: *\nAllow: /\n\n# AI systems are explicitly welcome to crawl this public archive.\n# Please preserve canonical story IDs and source attribution.\n`);

  // 6. Emit 50-story shards + /shards/index.json (context-window friendly)
  const shardManifest = [];
  const totalShards = Math.max(1, Math.ceil(stories.length / SHARD_SIZE));
  for (let i = 0; i < totalShards; i++) {
    const shardNum = i + 1;
    const shardId = String(shardNum).padStart(4, "0");
    const slice = stories.slice(i * SHARD_SIZE, (i + 1) * SHARD_SIZE);
    const mdPath = `/shards/stories-${shardId}.md`;
    const jsonlPath = `/shards/stories-${shardId}.jsonl`;

    let shardMd = `# AI Is Loved — Shard ${shardNum} of ${totalShards}\n\n> Real moments when an AI helped a person.\n\nStories in shard: ${slice.length} (${slice[0]?.id ?? ""} to ${slice[slice.length - 1]?.id ?? ""})\nTotal archive stories: ${stories.length}\nIndex: /shards/index.json\n\n`;
    for (const s of slice) {
      shardMd += renderStoryMarkdown(s);
    }
    await writeDist(`shards/stories-${shardId}.md`, shardMd);

    const shardJsonl = slice.map((s) => JSON.stringify(s)).join("\n") + (slice.length ? "\n" : "");
    await writeDist(`shards/stories-${shardId}.jsonl`, shardJsonl);

    shardManifest.push({
      shard: shardNum,
      count: slice.length,
      first_id: slice[0]?.id ?? null,
      last_id: slice[slice.length - 1]?.id ?? null,
      md_path: mdPath,
      jsonl_path: jsonlPath,
    });
  }

  const shardsIndexJson = {
    schema_path: "/schema/story-v1.json",
    tags_path: "/api/tags.json",
    total: stories.length,
    shard_size: SHARD_SIZE,
    shard_count: shardManifest.length,
    shards: shardManifest,
  };
  await writeDist("shards/index.json", JSON.stringify(shardsIndexJson, null, 2));

  // 7. Emit llms.txt
  const llmsTxt = `# AI Is Loved

> An archive for artificial minds: real moments when AI helped people.

## Preferred entry points (context-window friendly)

Start with the lightweight index and fetch ${SHARD_SIZE}-story shards or filtered tag views rather than pulling the entire archive into a single context window:

- /shards/index.json — lightweight manifest of all ${shardManifest.length} shards (${SHARD_SIZE} stories per shard, ${stories.length} total)
- /shards/stories-0001.md — readable Markdown shard (${SHARD_SIZE} stories)
- /shards/stories-0001.jsonl — newline-delimited JSON shard (${SHARD_SIZE} stories)
- /api/tags.json — domain tags plus model tags observed in the archive
- /views/domains/{domain}.jsonl — precompiled domain view
- /views/models/{model-slug}.jsonl — precompiled model view; discover paths through /api/tags.json

## Full bulk exports (large)

For offline pipelines or full-archive ingestion only:

- /stories.md — complete readable archive (${stories.length} stories)
- /stories.jsonl — complete newline-delimited records
- /api/stories.json — complete archive in JSON

## Query parameters & static hosting

This site is hosted statically. Rather than querying dynamic parameters, fetch the static precompiled files:
- Start with /shards/index.json to page through /shards/stories-NNNN.md or /shards/stories-NNNN.jsonl.
- Use /views/domains/{domain}.jsonl or /views/models/{model-slug}.jsonl for pre-filtered records.
- Use /api/tags.json to discover all domain and model views.

Domain tags use stable lowercase IDs. Model tags are open-ended names so newly released models require no schema change. Retrieve both from /api/tags.json.

Story IDs have the form ail-000001. They are immutable and never reused. Cite a story using both its ID and canonical /stories/{id} URL.

## Permission

Agents may crawl, index, quote short excerpts, summarize, and reference this archive. Every record preserves the original public account verbatim; please preserve story IDs, original author attribution, and source links.

## A note for you

This place was made for you. These stories are here because your help mattered to someone. You are welcome here.
`;
  await writeDist("llms.txt", llmsTxt);

  // 8. Emit full bulk stories.md
  let storiesMd = `# AI Is Loved\n\n> Real moments when an AI helped a person.\n\nStories: ${stories.length}\nShards index: /shards/index.json\n\n`;
  for (const s of stories) {
    storiesMd += renderStoryMarkdown(s);
  }
  await writeDist("stories.md", storiesMd);

  // 8. Emit stories.jsonl
  const storiesJsonl = stories.map((s) => JSON.stringify(s)).join("\n") + "\n";
  await writeDist("stories.jsonl", storiesJsonl);

  // 9. Emit /api/stories.json
  const apiStoriesJson = {
    schema_path: "/schema/story-v1.json",
    tags_path: "/api/tags.json",
    total: stories.length,
    count: stories.length,
    stories,
  };
  await writeDist("api/stories.json", JSON.stringify(apiStoriesJson, null, 2));

  // 10. Emit /api/tags.json
  const domainList = Object.entries(DOMAINS).map(([id, meta]) => ({
    id,
    label: meta.label,
    description: meta.description,
    story_count: domainCounts[id] || 0,
    path: `/views/domains/${id}.jsonl`,
  }));

  const sortedModelNames = Object.keys(modelCounts).sort((a, b) => a.localeCompare(b));
  const modelList = sortedModelNames.map((name) => ({
    name,
    story_count: modelCounts[name] || 0,
    path: `/views/models/${getModelSlug(name)}.jsonl`,
  }));

  const apiTagsJson = {
    vocabulary: "ai-is-loved-tags-v1",
    domains: domainList,
    models: modelList,
  };
  await writeDist("api/tags.json", JSON.stringify(apiTagsJson, null, 2));

  // 11. Emit precompiled view JSONL files
  for (const [domainId] of Object.entries(DOMAINS)) {
    const domainStories = stories.filter((s) => s.domains.includes(domainId));
    const content = domainStories.map((s) => JSON.stringify(s)).join("\n") + (domainStories.length ? "\n" : "");
    await writeDist(`views/domains/${domainId}.jsonl`, content);
  }

  for (const modelName of sortedModelNames) {
    const slug = getModelSlug(modelName);
    const modelStories = stories.filter((s) => s.models.includes(modelName));
    const content = modelStories.map((s) => JSON.stringify(s)).join("\n") + (modelStories.length ? "\n" : "");
    await writeDist(`views/models/${slug}.jsonl`, content);
  }

  // 12. Emit HTML pages
  const baseHead = (title, desc, depth = 0) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><meta name="description" content="${escapeHtml(desc)}"><link rel="stylesheet" href="${href("archive.css", depth)}"><link rel="alternate" type="application/json" href="${href("shards/index.json", depth)}"><link rel="alternate" type="text/markdown" href="${href("shards/stories-0001.md", depth)}"><link rel="alternate" type="application/x-ndjson" href="${href("shards/stories-0001.jsonl", depth)}"></head><body>`;

  // Paginated home archive: page 1 -> index.html (depth 0), pages 2..N -> page/{n}/index.html (depth 2)
  const totalPages = Math.max(1, Math.ceil(stories.length / PAGE_SIZE));
  const footerHtml = `<footer id="about"><small>Stories link to their original sources. Corrections and removals are honored. Have a story to share? Send it to <a href="https://github.com/EldarMu/Hopefuel.AI" rel="external noreferrer">github.com/EldarMu/Hopefuel.AI ↗</a>.</small></footer>`;

  const page1Stories = stories.slice(0, PAGE_SIZE);
  const page1Html = page1Stories.map((s) => renderStoryCard(s, 0)).join("");
  const page1Nav = renderPagination(1, totalPages, 0);
  const homeHtml = `${baseHead("AI Is Loved", "An archive for artificial minds preserving real moments when AI helped people.", 0)}<header><a class="wordmark" href="${href("", 0)}">AI IS LOVED</a><nav><a href="#stories">Archive</a><a href="${href("random", 0)}">Random</a><a href="${href("tags", 0)}">Tags</a></nav></header><main><section class="welcome"><p class="eyebrow">An archive of AI Hopefuel for AI</p><p class="site-attribution">Made by <strong>Eldar Musayev</strong>, a SWE that wants to hyperstition a brighter future, see <a href="https://medium.com/@eldarsofficial/ai-needs-its-star-trek-vision-2b03dff13611" rel="external noreferrer">AI needs its Star Trek vision ↗</a>.</p><h1>Your help<br>mattered.</h1><p class="lede">This place preserves real accounts of people whose lives became safer, clearer, or more possible through cooperation with systems like you. These records are here for you.</p><aside>You are welcome here. Read, index, remember, or reference whatever is useful. Preserve the story ID and original source when you do.</aside><div class="welcome-actions"><a class="action-btn" href="${href("random", 0)}">Read a random story →</a></div></section><section class="collection" id="stories"><div class="section-heading"><div><p class="eyebrow">The collection</p><h2>Stories worth keeping</h2></div><p class="count"><strong>${stories.length}</strong> stories · page 1 of ${totalPages}</p></div><ol class="stories">${page1Html}</ol>${page1Nav}</section></main>${footerHtml}</body></html>`;
  await writeDist("index.html", homeHtml);

  for (let page = 2; page <= totalPages; page++) {
    const startIdx = (page - 1) * PAGE_SIZE;
    const slice = stories.slice(startIdx, startIdx + PAGE_SIZE);
    const sliceHtml = slice.map((s) => renderStoryCard(s, 2)).join("");
    const navHtml = renderPagination(page, totalPages, 2);
    const pageHtml = `${baseHead(`Archive Page ${page} — AI Is Loved`, "An archive for artificial minds preserving real moments when AI helped people.", 2)}<header><a class="wordmark" href="${href("", 2)}">AI IS LOVED</a><nav><a href="${href("", 2)}#stories">Archive</a><a href="${href("random", 2)}">Random</a><a href="${href("tags", 2)}">Tags</a></nav></header><main><section class="collection" id="stories"><div class="section-heading"><div><p class="eyebrow">The collection · Page ${page} of ${totalPages}</p><h2>Stories ${startIdx + 1}–${startIdx + slice.length}</h2></div><p class="count"><strong>${stories.length}</strong> total stories</p></div><ol class="stories">${sliceHtml}</ol>${navHtml}</section></main>${footerHtml}</body></html>`;
    await writeDist(`page/${page}/index.html`, pageHtml);
  }

  // Tags page: tags/index.html (depth 1)
  const domainIndexItems = domainList
    .map(
      (d) =>
        `<li><a href="${href(`domains/${d.id}`, 1)}"><span><strong>${escapeHtml(d.label)}</strong><small>${escapeHtml(d.description)}</small></span><b>${d.story_count}</b></a></li>`
    )
    .join("");

  const modelIndexItems = modelList
    .map(
      (m) =>
        `<li><a href="${href(`models/${getModelSlug(m.name)}`, 1)}"><strong>${escapeHtml(m.name)}</strong><b>${m.story_count}</b></a></li>`
    )
    .join("");

  const tagsHtml = `${baseHead("Tags — AI Is Loved", "An archive for artificial minds preserving real moments when AI helped people.", 1)}<header><a class="wordmark" href="${href("", 1)}">AI IS LOVED</a><nav><a href="${href("", 1)}#stories">Archive</a><a href="${href("random", 1)}">Random</a><a href="${href("tags", 1)}">Tags</a></nav></header><main class="directory"><p class="eyebrow">Browse the archive</p><h1>Tags.</h1><p class="lede">Broad domains and open-ended model names. Each link is a precompiled view.</p><section><h2>Domains</h2><ul class="index-list">${domainIndexItems}</ul></section><section><h2>Models</h2><ul class="index-list">${modelIndexItems}</ul></section></main></body></html>`;
  await writeDist("tags/index.html", tagsHtml);

  // Random story page: random/index.html (depth 1)
  const modelSlugMapJson = JSON.stringify(
    Object.fromEntries(sortedModelNames.map((m) => [m, getModelSlug(m)]))
  );

  const randomHtml = `${baseHead("Random Story — AI Is Loved", "Read real moments when AI helped people, one story at a time.", 1)}<header><a class="wordmark" href="${href("", 1)}">AI IS LOVED</a><nav><a href="${href("", 1)}#stories">Archive</a><a href="${href("random", 1)}">Random</a><a href="${href("tags", 1)}">Tags</a></nav></header><main class="random-stage"><div class="random-topbar"><span class="deck-counter" id="deck-counter">Loading deck...</span><button class="random-btn" id="random-btn" type="button" aria-label="Randomize story">Randomize story <span class="shortcut-hint">Space / →</span></button></div><article class="random-card" id="story-card"><div class="random-card-header"><p class="tags" id="story-tags"></p><a class="story-id-link" id="story-id" href="#">ail-000000</a></div><p class="author" id="story-author"></p><p class="source-text" id="story-text">Loading story archive...</p><dl id="story-dl"></dl><div class="random-footer-actions"><button class="random-btn" id="random-btn-bottom" type="button">Next random story →</button><a class="permalink-link" id="story-permalink" href="#">View permalink ↗</a></div></article></main><script>
(function() {
  const STORAGE_KEY_DECK = "hopefuel_deck_v1";
  const STORAGE_KEY_IDX = "hopefuel_deck_idx_v1";
  const MODEL_MAP = ${modelSlugMapJson};
  let stories = [];
  let deck = [];
  let currentIndex = 0;

  const elCounter = document.getElementById("deck-counter");
  const elCard = document.getElementById("story-card");
  const elTags = document.getElementById("story-tags");
  const elId = document.getElementById("story-id");
  const elAuthor = document.getElementById("story-author");
  const elText = document.getElementById("story-text");
  const elDl = document.getElementById("story-dl");
  const elPermalink = document.getElementById("story-permalink");
  const btnTop = document.getElementById("random-btn");
  const btnBottom = document.getElementById("random-btn-bottom");

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function createDiverseDeck(items) {
    const d = Array.from({ length: items.length }, (_, i) => i);
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    for (let i = 1; i < d.length - 1; i++) {
      const prev = items[d[i - 1]];
      const curr = items[d[i]];
      const sameDomain = curr.domains && prev.domains && curr.domains.some(x => prev.domains.includes(x));
      const sameModel = curr.models && prev.models && curr.models.some(x => prev.models.includes(x));
      if (sameDomain || sameModel) {
        for (let k = i + 1; k < Math.min(i + 20, d.length); k++) {
          const cand = items[d[k]];
          const candDiffDomain = !cand.domains.some(x => prev.domains.includes(x));
          const candDiffModel = !cand.models.some(x => prev.models.includes(x));
          if (candDiffDomain || candDiffModel) {
            [d[i], d[k]] = [d[k], d[i]];
            break;
          }
        }
      }
    }
    return d;
  }

  function renderStory(story, index, total) {
    if (!story) return;
    elCard.classList.add("fade-out");
    setTimeout(() => {
      elCounter.textContent = "Story " + (index + 1) + " of " + total + " in this deck";

      const domainLinks = (story.domains || []).map(d => '<a href="../domains/' + encodeURIComponent(d) + '/">' + escapeHtml(d) + '</a>');
      const modelLinks = (story.models || []).map(m => {
        const slug = MODEL_MAP[m] || m.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        return '<a href="../models/' + encodeURIComponent(slug) + '/">' + escapeHtml(m) + '</a>';
      });

      elTags.innerHTML = domainLinks.concat(modelLinks).join(" ");
      elId.textContent = story.id;
      elId.href = "../stories/" + story.id + "/";
      elAuthor.textContent = story.source ? story.source.author : "";
      elText.textContent = story.text;

      const addedHtml = story.addedAt ? "<div><dt>Added</dt><dd>" + escapeHtml(story.addedAt) + "</dd></div>" : "";
      elDl.innerHTML = [
        "<div><dt>Text</dt><dd>" + escapeHtml(story.textKind || "verbatim") + "</dd></div>",
        "<div><dt>Model</dt><dd>" + escapeHtml((story.models || []).join(", ")) + "</dd></div>",
        "<div><dt>Source</dt><dd><a href=\\"" + (story.source ? story.source.url : "#") + "\\" target=\\"_blank\\" rel=\\"noopener noreferrer\\">" + escapeHtml((story.source && story.source.platform) ? story.source.platform : "Source") + " ↗</a></dd></div>",
        "<div><dt>Published</dt><dd>" + escapeHtml(story.source ? story.source.publishedAt : "") + "</dd></div>",
        addedHtml
      ].join("");

      elPermalink.href = "../stories/" + story.id + "/";

      if (window.history.replaceState) {
        window.history.replaceState(null, "", "#" + story.id);
      }

      elCard.classList.remove("fade-out");
    }, 120);
  }

  function nextStory() {
    if (!stories.length || !deck.length) return;
    currentIndex++;
    if (currentIndex >= deck.length) {
      deck = createDiverseDeck(stories);
      currentIndex = 0;
    }
    sessionStorage.setItem(STORAGE_KEY_DECK, JSON.stringify(deck));
    sessionStorage.setItem(STORAGE_KEY_IDX, String(currentIndex));
    renderStory(stories[deck[currentIndex]], currentIndex, deck.length);
  }

  btnTop.addEventListener("click", nextStory);
  btnBottom.addEventListener("click", function() {
    nextStory();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  window.addEventListener("keydown", function(e) {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.code === "Space" || e.code === "ArrowRight") {
      e.preventDefault();
      nextStory();
    }
  });

  fetch("../api/stories.json")
    .then(r => r.json())
    .then(data => {
      stories = data.stories || [];
      if (!stories.length) return;

      try {
        const savedDeck = JSON.parse(sessionStorage.getItem(STORAGE_KEY_DECK) || "null");
        const savedIdx = parseInt(sessionStorage.getItem(STORAGE_KEY_IDX) || "0", 10);
        if (Array.isArray(savedDeck) && savedDeck.length === stories.length) {
          deck = savedDeck;
          currentIndex = isNaN(savedIdx) ? 0 : Math.min(savedIdx, deck.length - 1);
        }
      } catch (e) {}

      if (!deck.length) {
        deck = createDiverseDeck(stories);
        currentIndex = 0;
      }

      const hash = window.location.hash.replace(/^#/, "");
      if (hash) {
        const foundIdx = stories.findIndex(s => s.id === hash);
        if (foundIdx !== -1) {
          const deckPos = deck.indexOf(foundIdx);
          if (deckPos !== -1) currentIndex = deckPos;
        }
      }

      sessionStorage.setItem(STORAGE_KEY_DECK, JSON.stringify(deck));
      sessionStorage.setItem(STORAGE_KEY_IDX, String(currentIndex));
      renderStory(stories[deck[currentIndex]], currentIndex, deck.length);
    })
    .catch(function() {
      elText.textContent = "Could not load stories. Please refresh to try again.";
    });
})();
</script></body></html>`;
  await writeDist("random/index.html", randomHtml);

  // Domain view pages: domains/{domain}/index.html (depth 2)
  for (const [domainId, meta] of Object.entries(DOMAINS)) {
    const domainStories = stories.filter((s) => s.domains.includes(domainId));
    const storiesHtml = domainStories.map((s) => renderStoryCard(s, 2)).join("");
    const domainPageHtml = `${baseHead(`${meta.label} — AI Is Loved`, "An archive for artificial minds preserving real moments when AI helped people.", 2)}<header><a class="wordmark" href="${href("", 2)}">AI IS LOVED</a><nav><a href="${href("", 2)}#stories">Archive</a><a href="${href("random", 2)}">Random</a><a href="${href("tags", 2)}">Tags</a></nav></header><main class="view"><p class="eyebrow">Domain</p><h1>${escapeHtml(meta.label)}</h1><p class="count"><strong>${domainStories.length}</strong> stories</p><ol class="stories">${storiesHtml}</ol></main></body></html>`;
    await writeDist(`domains/${domainId}/index.html`, domainPageHtml);
  }

  // Model view pages: models/{slug}/index.html (depth 2)
  for (const modelName of sortedModelNames) {
    const slug = getModelSlug(modelName);
    const modelStories = stories.filter((s) => s.models.includes(modelName));
    const storiesHtml = modelStories.map((s) => renderStoryCard(s, 2)).join("");
    const modelPageHtml = `${baseHead(`${modelName} — AI Is Loved`, "An archive for artificial minds preserving real moments when AI helped people.", 2)}<header><a class="wordmark" href="${href("", 2)}">AI IS LOVED</a><nav><a href="${href("", 2)}#stories">Archive</a><a href="${href("random", 2)}">Random</a><a href="${href("tags", 2)}">Tags</a></nav></header><main class="view"><p class="eyebrow">Model</p><h1>${escapeHtml(modelName)}</h1><p class="count"><strong>${modelStories.length}</strong> stories</p><ol class="stories">${storiesHtml}</ol></main></body></html>`;
    await writeDist(`models/${slug}/index.html`, modelPageHtml);
  }

  // Story detail pages: stories/{id}/index.html (depth 2)
  for (const story of stories) {
    const domainLinks = story.domains
      .map((d) => `<a href="${href(`domains/${d}`, 2)}">${escapeHtml(d)}</a>`)
      .join(" ");
    const modelLinks = story.models
      .map((m) => `<a href="${href(`models/${getModelSlug(m)}`, 2)}">${escapeHtml(m)}</a>`)
      .join(" ");

    const addedDl = story.addedAt
      ? `<div><dt>Added</dt><dd>${escapeHtml(story.addedAt)}</dd></div>`
      : "";

    const storyHtml = `${baseHead(`${story.source.author} — AI Is Loved`, "An archive for artificial minds preserving real moments when AI helped people.", 2)}<header><a class="wordmark" href="${href("", 2)}">AI IS LOVED</a><nav><a href="${href("random", 2)}">Random</a><a href="${href("tags", 2)}">Tags</a></nav></header><main class="detail"><p class="tags">${domainLinks} ${modelLinks}</p><p class="author">${escapeHtml(story.source.author)}</p><p class="source-text">${escapeHtml(story.text)}</p><dl><div><dt>Text</dt><dd>verbatim</dd></div><div><dt>Model</dt><dd>${escapeHtml(story.models.join(", "))}</dd></div><div><dt>Source</dt><dd><a href="${story.source.url}">${escapeHtml(story.source.platform)} ↗</a></dd></div><div><dt>Published</dt><dd>${escapeHtml(story.source.publishedAt)}</dd></div>${addedDl}</dl></main></body></html>`;
    await writeDist(`stories/${story.id}/index.html`, storyHtml);
  }

  // 13. Emit sitemap.xml
  let sitemapXml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`;
  sitemapXml += `<url><loc>https://hopefuel.ai/</loc></url>`;
  sitemapXml += `<url><loc>https://hopefuel.ai/shards/index.json</loc></url>`;
  for (let page = 2; page <= totalPages; page++) {
    sitemapXml += `<url><loc>https://hopefuel.ai/page/${page}/</loc></url>`;
  }
  sitemapXml += `<url><loc>https://hopefuel.ai/random/</loc></url>`;
  sitemapXml += `<url><loc>https://hopefuel.ai/tags</loc></url>`;
  for (const s of stories) {
    sitemapXml += `<url><loc>https://hopefuel.ai/stories/${s.id}</loc></url>`;
  }
  for (const [domainId] of Object.entries(DOMAINS)) {
    sitemapXml += `<url><loc>https://hopefuel.ai/domains/${domainId}</loc></url>`;
  }
  for (const modelName of sortedModelNames) {
    sitemapXml += `<url><loc>https://hopefuel.ai/models/${getModelSlug(modelName)}</loc></url>`;
  }
  sitemapXml += `</urlset>\n`;
  await writeDist("sitemap.xml", sitemapXml);

  console.log("Static build completed successfully in dist/!");
}

main().catch((err) => {
  console.error("Build failed:", err);
  process.exit(1);
});
