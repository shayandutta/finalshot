// Builds docs/architecture/finalshot-architecture.excalidraw (all diagrams, stacked) from what exists in the code. Run: node scripts/architecture/build.mjs
// Update this file when the architecture changes (a new table, queue, LLM call or provider), then re-run it.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scene, C } from "./lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = join(root, "docs", "architecture");
const iconDir = join(out, "icons");
const Z = C.zone;
// Every diagram goes into ONE file, stacked top to bottom with a small gap between them (Shayan, 2026-11-25).
const parts = [];
const save = (name, s) => parts.push({ tag: name.slice(0, 2), name: name.replace(".excalidraw", ""), s });
const GAP_Y = 320;

function writeCombined(file) {
  const elements = [], files = {};
  let cursor = 0;
  for (const { tag, name, s } of parts) {
    const bounds = s.elements.map((e) => {
      if (!e.points) return [e.x, e.y, e.x + e.width, e.y + e.height];
      const xs = e.points.map((p) => e.x + p[0]), ys = e.points.map((p) => e.y + p[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    });
    const minX = Math.min(...bounds.map((b) => b[0])), minY = Math.min(...bounds.map((b) => b[1])), maxY = Math.max(...bounds.map((b) => b[3]));
    const dx = -minX, dy = cursor - minY;
    // ids restart in every scene: prefix them so the merged file has no clashes
    const p = (v) => (v ? `${tag}-${v}` : v);
    for (const e of s.elements) {
      const m = { ...e, id: p(e.id), x: e.x + dx, y: e.y + dy, groupIds: e.groupIds.map(p), boundElements: e.boundElements.map((b) => ({ ...b, id: p(b.id) })) };
      if (e.type === "text") m.containerId = p(e.containerId);
      if (e.startBinding) m.startBinding = { ...e.startBinding, elementId: p(e.startBinding.elementId) };
      if (e.endBinding) m.endBinding = { ...e.endBinding, elementId: p(e.endBinding.elementId) };
      elements.push(m);
    }
    Object.assign(files, s.files);
    console.log(`  ${name}: y ${Math.round(cursor)} to ${Math.round(cursor + maxY - minY)}`);
    cursor += maxY - minY + GAP_Y;
  }
  writeFileSync(join(out, file), JSON.stringify({ type: "excalidraw", version: 2, source: "finalshot scripts/architecture/build.mjs", elements,
    appState: { viewBackgroundColor: "#ffffff", gridSize: 20, currentItemFontFamily: 5 }, files }, null, 1));
  console.log(`wrote docs/architecture/${file} (${elements.length} elements)`);
}

// ---------------------------------------------------------------- 01 system layers
{
  const s = scene(iconDir, 11);
  const { box, zone, arrow, header, note, legend } = s;
  header(0, 0, 1180, 120, "Layers:", "What runs where: the browser, the API, the data stores,\nthe worker, the AI models and the GPU / media providers.\nEach zone is one layer; arrows are the main calls.");
  legend(1260, 0, [[C.blue, "our code (a module or process)"], [C.yellow, "a data store"], [C.purple, "an AI model"], [C.grey, "an outside provider", { dash: true }]]);

  zone(0, 200, 330, 1120, "People", "browser", Z.orange);
  const you = box(70, 300, 190, 110, "You", { shape: "ellipse", bg: C.orange });
  const web = box(40, 500, 250, 110, "Web app\n(apps/web)", { icons: [["nextdotjs", "Next.js"]] });
  const site = box(40, 760, 250, 110, "Public site\n(apps/site)", { icons: [["nextdotjs", "Next.js"]] });
  box(40, 1010, 250, 100, "Admin pages\n(/admin, CMS)", {});

  zone(420, 200, 410, 1120, "API (apps/api)", "NestJS: REST + a live event stream", Z.blue, { icons: [["nestjs"]] });
  const chat = box(460, 300, 330, 95, "Quickstart chat\nplans the film");
  const graph = box(460, 430, 330, 95, "Graph\nprojects, nodes, edges");
  const jobs = box(460, 560, 330, 95, "Jobs\ngenerate, approve, credits");
  const lib = box(460, 690, 330, 95, "Library + uploads");
  const rt = box(460, 820, 330, 95, "Realtime\nSSE event stream");
  box(460, 950, 330, 95, "Fix drifted + run report");
  box(460, 1080, 330, 95, "Admin + CMS");

  zone(920, 200, 400, 1120, "Data", "everything durable", Z.yellow);
  const pg = box(960, 320, 320, 120, "PostgreSQL\nall records, via Prisma", { bg: C.yellow, icons: [["postgresql", "Postgres"], ["prisma", "Prisma"]] });
  const redis = box(960, 620, 320, 120, "Redis\nqueues, live events,\nquota marks", { bg: C.yellow, icons: [["redis", "Redis"]] });
  const minio = box(960, 900, 320, 120, "Object storage\nimages, clips, films", { bg: C.yellow, icons: [["minio", "MinIO"], ["cloudflare", "R2"]] });

  zone(1410, 200, 440, 1120, "Worker (apps/worker)", "Node: BullMQ processors", Z.green);
  const relay = box(1460, 290, 340, 90, "Outbox relay\nevery 500 ms");
  const bull = box(1460, 420, 340, 110, "BullMQ queues: generation,\ncontinuity, assembly, media", { icons: [["redis"]] });
  const gen = box(1460, 580, 340, 95, "Generation\nrefs, keyframes, clips");
  const cont = box(1460, 710, 340, 95, "Continuity\nclip checks");
  const asm = box(1460, 840, 340, 95, "Assembly\nedit, sound, finish", { icons: [["ffmpeg", "ffmpeg"]] });
  box(1460, 970, 340, 95, "Media\nupload processing");
  box(1460, 1100, 340, 95, "Sweeper\nstuck jobs");

  zone(1950, 200, 460, 560, "AI models", "text, vision, images, premium video", Z.purple);
  const gem = box(2000, 290, 360, 120, "Gemini\nplanner, judges,\nkeyframe images", { bg: C.purple, icons: [["googlegemini", "Gemini"]] });
  const cla = box(2000, 450, 360, 120, "Claude Sonnet\nback-up planner,\nlast judge (capped)", { bg: C.purple, icons: [["claude", "Claude"]] });
  const veo = box(2000, 610, 360, 110, "Veo on Vertex\npremium clips", { bg: C.purple, icons: [["googlecloud", "Vertex"]] });

  zone(1950, 800, 460, 520, "GPU + media providers", "paid GPU runs behind modal/guard.py", Z.grey);
  const modal = box(2000, 890, 360, 150, "Modal GPU apps\nWan 2.2, LTX-2, Wan camera,\nimages, finish, music", { bg: C.grey, icons: [["lucide-Cpu", "Modal"]] });
  const cf = box(2000, 1080, 360, 100, "Workers AI\nfree keyframe images", { bg: C.grey, icons: [["cloudflare", "Cloudflare"]] });
  box(2000, 1210, 360, 80, "fal Seedance, OpenAI image\n(paid mode only, off)", { bg: "#ffffff", dash: true, size: 16 });

  arrow(you, web, { label: "uses" });
  arrow(web, chat, { from: "r", to: "l", ft: 0.3, mid: 370, label: "REST" , labelAt: [335, 400] });
  arrow(rt, web, { from: "l", to: "r", tt: 0.75, mid: 395, label: "live events (SSE)", labelAt: [300, 870] });
  arrow(jobs, pg, { from: "r", to: "l", tt: 0.7, label: "job + outbox + credit\nhold, one transaction", labelAt: [800, 500] });
  arrow(redis, rt, { from: "l", to: "r", label: "pub/sub", labelAt: [830, 820] });
  arrow(pg, relay, { from: "r", to: "l", tt: 0.4, label: "pending outbox rows", labelAt: [1290, 270] });
  arrow(relay, bull, { label: "enqueue" });
  arrow(bull, redis, { from: "l", to: "r", tt: 0.3, dash: true, label: "lives in", labelAt: [1290, 560] });
  arrow(bull, gen, {});
  arrow(gen, gem, { from: "r", to: "l", ft: 0.2, mid: 1890 });
  arrow(gen, veo, { from: "r", to: "l", ft: 0.5, mid: 1905 });
  arrow(gen, modal, { from: "r", to: "l", ft: 0.8, mid: 1920, label: "keyframes,\njudges,\nclips", labelAt: [1862, 760] });
  arrow(asm, modal, { from: "r", to: "l", tt: 0.8, mid: 1880 });
  arrow(gen, minio, { from: "l", to: "r", ft: 0.7, mid: 1370, label: "outputs", labelAt: [1300, 870] });
  arrow(chat, gem, { from: "t", to: "t", via: [[625, 170], [2180, 170]], label: "plan the film (story, script, shot list)", labelAt: [1100, 140] });
  arrow(web, minio, { from: "l", to: "b", via: [[18, 555], [18, 1360], [1120, 1360]], dash: true, label: "uploads + downloads go straight to storage (presigned URLs)", labelAt: [200, 1330] });
  arrow(cont, gem, { from: "r", to: "l", ft: 0.3, tt: 0.8, mid: 1875, dash: true });
  note(1460, 1220, "every processor publishes\nprogress to Redis", { w: 260 });
  save("01-system-layers.excalidraw", s);
}

// ---------------------------------------------------------------- 02 database
{
  const s = scene(iconDir, 23);
  const { table, fk, zone, header, note, icons } = s;
  header(0, 0, 1500, 130, "Database:", "PostgreSQL via Prisma (packages/db/prisma/schema.prisma). 28 tables in 6 areas.\nPK = primary key, FK›X = foreign key to table X, ref›X = an id kept WITHOUT a foreign key\n(survives deletes on purpose). createdAt / updatedAt are left out.");
  icons([["postgresql", "Postgres"], ["prisma", "Prisma"]], 1700, 30, { size: 48 });

  const W = 390, GAP = 110, RH = 22;
  const hOf = (rows) => 34 + rows.length * RH + 8;
  /** stack tables in columns inside a zone; returns { name: tableEl } */
  const area = (x0, y0, title, sub, color, cols) => {
    const t = {};
    let maxH = 0;
    cols.forEach((col, ci) => {
      let y = y0 + 100;
      col.forEach(([name, rows, dy = 0]) => { y += dy; t[name] = table(x0 + 40 + ci * (W + GAP), y, name, rows, color); y += hOf(rows) + 60; });
      maxH = Math.max(maxH, y - y0);
    });
    zone(x0, y0, 40 * 2 + cols.length * W + (cols.length - 1) * GAP, maxH + 10, title, sub, color, {});
    return t;
  };
  const L = "#d0ebff", G = "#d3f9d8", P = "#e5dbff", Y = "#fff3bf", O = "#ffe8cc", R = "#ffe3e3";

  // films: the core pipeline
  const f = area(0, 200, "Films (core pipeline)", "a project is a graph of nodes; every generation is a job", Z.blue, [
    [["User", [["id", "String", "PK"], ["name", "String"]]],
     ["CreditEntry", [["id", "String", "PK"], ["userId", "String", "FK", "User"], ["type", "grant|hold|capture|release"], ["amount", "Int"], ["jobId", "String?", "ref", "Job"], ["idempotencyKey", "String", "unique"]], 40]],
    [["Project", [["id", "String", "PK"], ["userId", "String", "FK", "User"], ["title", "String"], ["showcase", "Boolean"], ["aspect", "16:9|9:16|1:1"], ["videoTier", "String"], ["imageProvider", "String"], ["videoModelId", "String?"], ["golden", "Boolean"], ["judgeModel", "String?"], ["activeRunId", "String?"]]],
     ["PipelineEvent", [["id", "String", "PK"], ["projectId", "String", "FK", "Project"], ["runId", "String"], ["ts", "DateTime"], ["stage", "String"], ["nodeId", "String?"], ["status", "String"], ["payload", "Json"]]]],
    [["Node", [["id", "String", "PK"], ["projectId", "String", "FK", "Project"], ["type", "NodeType"], ["params", "Json"], ["provider", "String"], ["modelId", "String"], ["seed", "Int"], ["status", "NodeStatus"], ["outputKey", "String?"], ["outputHash", "String?"], ["version", "Int"], ["fixRounds", "Int"], ["previewKey", "String?"], ["planKey", "String?"], ["approved", "Boolean?"]]],
     ["Edge", [["id", "String", "PK"], ["projectId", "String", "FK", "Project"], ["fromNodeId", "String", "FK", "Node"], ["toNodeId", "String", "FK", "Node"]]]],
    [["Job", [["id", "String", "PK"], ["projectId", "String", "FK", "Project"], ["nodeId", "String", "FK", "Node"], ["kind", "JobKind"], ["status", "JobStatus"], ["provider", "String"], ["providerJobId", "String?"], ["attempts", "Int"], ["costEstimate", "Int"], ["costActual", "Int?"], ["error", "String?"], ["inputHash", "String"], ["estimateUsd", "Decimal"], ["costUsd", "Decimal?"], ["request", "Json?"], ["outputKey", "String?"], ["idempotencyKey", "String", "unique"], ["startedAt", "DateTime?"], ["finishedAt", "DateTime?"]]],
     ["Outbox", [["id", "String", "PK"], ["jobId", "String", "FK", "Job"], ["queue", "String"], ["payload", "Json"], ["status", "pending|sent"], ["sentAt", "DateTime?"]]]],
    [["ContinuityResult", [["id", "String", "PK"], ["nodeId", "String", "FK", "Node"], ["jobId", "String", "FK", "Job"], ["cacheKey", "String"], ["score", "green|amber|red"], ["sameFace", "Float"], ["outfitMatches", "Boolean"], ["settingConsistent", "Boolean"], ["reason", "String"], ["medium", "String?"], ["criteria", "Json?"], ["judgeVersion", "String?"], ["judgeModel", "String?"], ["framesKeys", "Json"]]]],
  ]);
  const col = (n) => 40 + n * (W + GAP);
  fk(f.Project, "userId", f.User, {});
  fk(f.CreditEntry, "userId", f.User, { side: "r", via: (S) => [[S[0] + 40, S[1]], [S[0] + 40, f.User.y + f.User.height + 30], [f.User.x + W / 2, f.User.y + f.User.height + 30], [f.User.x + W / 2, f.User.y + f.User.height]] });
  fk(f.PipelineEvent, "projectId", f.Project, { side: "l", via: (S) => [[S[0] - 40, S[1]], [S[0] - 40, f.Project.y + 60], [S[0], f.Project.y + 60]] });
  fk(f.Node, "projectId", f.Project, {});
  fk(f.Edge, "fromNodeId", f.Node, { side: "r", via: (S) => [[S[0] + 40, S[1]], [S[0] + 40, f.Node.y + 60], [S[0], f.Node.y + 60]] });
  fk(f.Edge, "toNodeId", f.Node, { side: "r", via: (S) => [[S[0] + 55, S[1]], [S[0] + 55, f.Node.y + 80], [S[0], f.Node.y + 80]] });
  fk(f.Edge, "projectId", f.Project, { side: "l", ty: f.Project.y + 100 });
  fk(f.Job, "nodeId", f.Node, {});
  fk(f.Job, "projectId", f.Project, { side: "l", via: (S) => [[S[0] - 30, S[1]], [S[0] - 30, 270], [f.Project.x + W / 2, 270], [f.Project.x + W / 2, f.Project.y]] });
  fk(f.Outbox, "jobId", f.Job, { side: "r", via: (S) => [[S[0] + 40, S[1]], [S[0] + 40, f.Job.y + 60], [S[0], f.Job.y + 60]] });
  fk(f.ContinuityResult, "jobId", f.Job, {});
  fk(f.ContinuityResult, "nodeId", f.Node, { side: "l", via: (S) => [[S[0] - 40, S[1]], [S[0] - 40, 255], [f.Node.x + W / 2, 255], [f.Node.x + W / 2, f.Node.y]] });
  void col;

  const yRow2 = 200 + 1080;
  const p = area(0, yRow2, "Planning + library", "the chat, the user's uploads and saved @handles", Z.orange, [
    [["QuickstartSession", [["id", "String", "PK"], ["projectId", "String", "FK", "Project"], ["messages", "Json (chat)"], ["plan", "Json? (ShotList)"], ["aspect", "String"], ["durationSec", "Int"], ["status", "String"]]]],
    [["UserAsset", [["id", "String", "PK"], ["userId", "String", "ref", "User"], ["storageKey", "String"], ["mimeType", "String"], ["sizeBytes", "Int"], ["status", "String"], ["description", "String"], ["hasFace", "Boolean?"], ["consentAt", "DateTime?"], ["kind", "image|video"], ["analysisStatus", "String?"], ["analysis", "Json?"]]]],
    [["LibraryItem", [["id", "String", "PK"], ["userId", "String", "ref", "User"], ["kind", "actor|product|..."], ["handle", "@handle", "uniq/user"], ["name", "String"], ["description", "String"], ["labelText", "String?"], ["assetId", "String", "ref", "UserAsset"], ["photos", "Json"]]]],
  ]);
  fk(p.LibraryItem, "assetId", p.UserAsset, { dash: true });

  const ai = area(1500, yRow2, "AI calls", "every LLM call, and its cache", Z.purple, [
    [["LlmCall", [["id", "String", "PK"], ["projectId", "String?", "FK", "Project"], ["purpose", "String"], ["model", "String"], ["inputTokens", "Int"], ["outputTokens", "Int"], ["costUsd", "Float"], ["ok", "Boolean"]]],
     ["LlmCache", [["key", "String", "PK"], ["purpose", "String"], ["text", "String"]]]],
  ]);
  void ai;

  const mem = area(2040, yRow2, "Shot memory", "what worked: takes, ratings, craft rules", Z.green, [
    [["ShotMemory", [["jobId", "String", "PK ref"], ["nodeId", "String"], ["projectId", "String"], ["userId", "String", "tenant"], ["kind", "keyframe|clip"], ["planKey", "String?"], ["takenAt", "DateTime"], ["spec", "Json"], ["look", "Json"], ["prompt", "String"], ["model", "String"], ["refCount", "Int"], ["judge", "Json"], ["isCurrent", "Boolean"], ["approved", "Boolean?"], ["superseded", "Boolean"], ["complaint", "String?"], ["label", "good|bad|unknown"], ["strength", "String"], ["why", "String"], ["outputKey", "String?"], ["embedding", "Json?"], ["embedModel", "String?"]]]],
    [["ShotRating", [["jobId", "String", "PK ref", "ShotMemory"], ["rating", "Int 1-5"], ["note", "String"], ["by", "a role"]]],
     ["CraftRule", [["id", "String", "PK"], ["userId", "String", "tenant"], ["kind", "keyframe|clip"], ["useCase", "String?"], ["text", "String"], ["source", "String"], ["status", "proposed|approved"]]]],
  ]);
  fk(mem.ShotRating, "jobId", mem.ShotMemory, { dash: true });

  const yRow3 = yRow2 + 820;
  const adm = area(0, yRow3, "Admin + CMS", "admin logins, the public site's pages and media", Z.red, [
    [["AdminUser", [["id", "String", "PK"], ["email", "String", "unique"], ["passwordHash", "argon2id"], ["role", "ADMIN|EDITOR"], ["mustChangePassword", "Boolean"], ["active", "Boolean"]]],
     ["Session", [["id", "HMAC(token)", "PK"], ["userId", "String", "FK", "AdminUser"], ["expiresAt", "DateTime"], ["ip", "String?"], ["userAgent", "String?"]]],
     ["AuditLog", [["id", "String", "PK"], ["userId", "String?", "FK", "AdminUser"], ["action", "String"], ["entity", "String"], ["entityId", "String?"], ["diff", "Json"]]]],
    [["MediaAsset", [["id", "String", "PK"], ["kind", "image|video"], ["status", "MediaStatus"], ["storageKey", "String"], ["posterKey", "String?"], ["previewKey", "String?"], ["optimizedKey", "String?"], ["width", "Int?"], ["height", "Int?"], ["durationSec", "Float?"], ["sizeBytes", "Int"], ["mimeType", "String"], ["altText", "String"], ["credit", "String?"], ["error", "String?"], ["createdBy", "String"]]],
     ["SiteSettings", [["id", "\"site\"", "PK"], ["siteName", "String"], ["tagline", "String"], ["ogImageAssetId", "String?", "ref", "MediaAsset"], ["navLinks", "Json"], ["footer", "Json"]]]],
    [["ShowcaseFilm", [["id", "String", "PK"], ["title", "String"], ["slug", "String", "unique"], ["logline", "String"], ["videoAssetId", "String", "ref", "MediaAsset"], ["posterAssetId", "String", "ref", "MediaAsset"], ["canvasAssetId", "String?", "ref", "MediaAsset"], ["projectId", "String?", "ref", "Project"], ["featured", "Boolean"], ["order", "Int"], ["status", "draft|published"]]],
     ["Page", [["id", "String", "PK"], ["slug", "String", "unique"], ["title", "String"], ["status", "draft|published"], ["publishedAt", "DateTime?"]]],
     ["Section", [["id", "String", "PK"], ["pageId", "String", "FK", "Page"], ["type", "hero|showcase|..."], ["order", "Int"], ["data", "Json"], ["status", "draft|published"]]]],
  ]);
  fk(adm.Session, "userId", adm.AdminUser, { side: "r", via: (S) => [[S[0] + 40, S[1]], [S[0] + 40, adm.AdminUser.y + 60], [S[0], adm.AdminUser.y + 60]] });
  fk(adm.AuditLog, "userId", adm.AdminUser, { side: "r", via: (S) => [[S[0] + 55, S[1]], [S[0] + 55, adm.AdminUser.y + 80], [S[0], adm.AdminUser.y + 80]] });
  fk(adm.ShowcaseFilm, "videoAssetId", adm.MediaAsset, { dash: true });
  fk(adm.Section, "pageId", adm.Page, { side: "r", via: (S) => [[S[0] + 40, S[1]], [S[0] + 40, adm.Page.y + 17], [S[0], adm.Page.y + 17]] });

  area(1500, yRow3, "Quality + launch", "the approver's ratings, the private gallery, the waitlist", Z.teal, [
    [["GoldenRating", [["id", "String", "PK"], ["runId", "String", "uniq w/ idea"], ["ideaId", "String"], ["rating", "Int? 1-5"], ["flowOk", "Boolean?"], ["notes", "String"]]],
     ["WaitlistEntry", [["id", "String", "PK"], ["email", "String", "unique"], ["role", "String"], ["note", "String"], ["source", "String"]]]],
    [["GoldenGallery", [["id", "String", "PK"], ["storageKey", "String"], ["mimeType", "String"], ["sizeBytes", "Int"], ["source", "String"], ["description", "String"], ["ideaId", "String?"], ["status", "String"]]]],
  ]);

  note(2560, yRow3 + 100, "Enums\nNodeType: character_sheet, location_ref,\n  shot_keyframe, shot_video, final_film\nNodeStatus: idle, stale, queued, running,\n  waiting_quota, succeeded, failed\nJobKind: generation, continuity, assembly\nJobStatus: queued, running, waiting_quota,\n  succeeded, failed", { bg: "#fff9db", size: 15 });
  note(2560, yRow3 + 420, "Cross-area links (not drawn):\nQuickstartSession, LlmCall › Project\nUserAsset, LibraryItem, CraftRule › User\nShotMemory › Job (by jobId)\nShowcaseFilm › Project\nCreditEntry.jobId has no FK on purpose:\nthe credit ledger is append-only and must\nsurvive deleting a project.", { size: 15 });
  save("02-database.excalidraw", s);
}

// ---------------------------------------------------------------- 03 AI agents + LLM calls
{
  const s = scene(iconDir, 37);
  const { box, zone, arrow, header, note, legend } = s;
  header(0, 0, 1500, 120, "AI agents:", "Where an LLM is called, in order, and which model answers.\nPurple = an LLM call (its `purpose` in code under it). Green = a check in code.\nEverything else is plain code.");
  legend(1600, 0, [[C.purple, "LLM call"], [C.green, "check in code"], [C.orange, "you decide"]]);
  const llm = (x, y, label, purpose, o = {}) => box(x, y, o.w || 260, o.h || 100, label, { bg: C.purple, sub: purpose, ...o });

  zone(0, 200, 2040, 780, "Planning agent", "API: apps/api/src/quickstart/chat.service.ts, one step after another, each shown live in the chat", Z.purple, { icons: [["lucide-Bot"]] });
  const idea = box(40, 300, 260, 110, "Your idea or script\n+ @library, photos,\nvideo", { shape: "ellipse", bg: C.orange, size: 17 });
  const conc = llm(380, 305, "3 concepts", "concepts");
  const cj = llm(720, 305, "Judge pre-picks one", "concept_judge");
  const pick = box(1070, 290, 230, 130, "You pick", { shape: "diamond", bg: C.orange });
  const refs = llm(1380, 305, "Read your photos", "reference");
  const vid = llm(1720, 305, "Analyse your video", "refvideo", { w: 280 });

  const story = llm(1720, 560, "Story", "story", { w: 280 });
  const script = llm(1380, 560, "Script", "script");
  const place = llm(1040, 560, "Place research", "place_research");
  const plan = llm(700, 560, "Shot planner", "shotlist", { icons: [["googlegemini"], ["claude"]] });
  const checks = box(360, 560, 260, 100, "Plan checks\ncontinuity, eye lines,\nplaces, transitions", { bg: C.green, size: 17 });
  const rsel = llm(40, 560, "Pick references\nper shot", "refselect");

  const est = box(40, 820, 260, 100, "Estimate + caps", { bg: C.green });
  const card = box(380, 820, 260, 100, "Plan card", {});
  const ok = box(720, 800, 240, 140, "You approve", { shape: "diamond", bg: C.orange });

  arrow(idea, conc);
  arrow(conc, cj);
  arrow(cj, pick);
  arrow(pick, refs, { label: "concept", labelAt: [1300, 440] });
  arrow(refs, vid);
  arrow(vid, story, { label: "(if a video\nis attached)", labelAt: [1880, 450] });
  arrow(story, script);
  arrow(script, place);
  arrow(place, plan);
  arrow(plan, checks, { from: "l", to: "r" });
  arrow(checks, plan, { from: "t", to: "t", via: [[490, 525], [830, 525]], color: C.red, label: "errors go back (≤ 4 repairs)" });
  arrow(checks, rsel, { label: "passes", labelAt: [300, 680] });
  arrow(rsel, est);
  arrow(est, card);
  arrow(card, ok);
  note(1060, 820, "Concepts: Idea mode only.\nScript mode skips story.\nA hand-written place pack (Tokyo)\nskips place research.", { w: 330 });

  zone(2140, 200, 860, 780, "Which model answers", "packages/llm/src/factory.ts", Z.purple);
  const pg1 = box(2180, 330, 260, 110, "Gemini flash", { bg: C.purple, icons: [["googlegemini"]] });
  const pc1 = box(2620, 330, 300, 110, "Claude Sonnet", { bg: C.purple, icons: [["claude"]] });
  arrow(pg1, pc1, { label: "Gemini out\nor failing", dash: true, labelAt: [2460, 300] });
  s.text(2180, 290, "Planning", { size: 20 });
  s.text(2180, 560, "Judging", { size: 20 });
  const j1 = box(2180, 600, 230, 100, "Gemini flash", { bg: C.purple, icons: [["googlegemini"]] });
  const j2 = box(2470, 600, 220, 100, "flash-lite", { bg: C.purple, icons: [["googlegemini"]] });
  const j3 = box(2750, 600, 220, 100, "Claude Sonnet", { bg: C.purple, icons: [["claude"]] });
  arrow(j1, j2, { dash: true, label: "quota", labelAt: [2415, 580] });
  arrow(j2, j3, { dash: true, label: "quota", labelAt: [2695, 580] });
  note(2180, 790, "LLM_PLANNER=claude: plans only on Claude.\nClaude spend has a daily $ cap from the ledger\n(judges $3/day). Vertex pauses at VERTEX_MAX_USD.", { w: 520 });

  zone(0, 1080, 2040, 640, "Judges in the worker", "apps/worker/src/generation + continuity: they decide whether a picture or clip is kept", Z.purple);
  const kf = box(40, 1200, 260, 110, "Keyframe image", { icons: [["googlegemini"], ["cloudflare"]] });
  const gate = llm(380, 1200, "Keyframe gate\nidentity, people, gaze", "continuity", { h: 110 });
  const real = llm(720, 1200, "Realism\ncrowd, traffic, signs", "continuity (realism)", { h: 110 });
  const prod = llm(1060, 1200, "Product label", "product_check", { h: 110 });
  const keep = box(1400, 1210, 220, 90, "Kept", { bg: C.green });
  arrow(kf, gate);
  arrow(gate, real);
  arrow(real, prod);
  arrow(prod, keep);
  arrow(gate, kf, { from: "b", to: "b", via: [[510, 1350], [170, 1350]], color: C.red, label: "redraw (≤ 3 tries)" });

  const clip = box(40, 1470, 260, 110, "Clip", { icons: [["lucide-Video"]] });
  const cc = llm(380, 1470, "Clip check\n+ near-still (ffmpeg)", "continuity", { h: 110 });
  const take = box(720, 1480, 260, 90, "Retake: best of 2", { bg: C.green });
  const cut = llm(1060, 1470, "Cut check on the film\n(never fails the film)", "continuity", { h: 110, w: 300 });
  const fix = llm(1420, 1470, "Fix drifted (API)", "fixplan", { h: 110 });
  arrow(clip, cc);
  arrow(cc, take);
  arrow(take, cut, { label: "edit", labelAt: [995, 1440] });
  const memo = llm(1700, 1200, "Shot memory\npast good takes", "memory_embed / _query", { h: 110, w: 300 });
  arrow(memo, kf, { from: "t", to: "t", via: [[1850, 1160], [170, 1160]], dash: true, label: "craft notes into the keyframe prompt" });

  zone(2140, 1080, 860, 640, "Every call goes through LlmClient", "packages/llm/src/client.ts", Z.yellow);
  const cl = box(2180, 1180, 300, 110, "LlmClient\nschema check, repair", {});
  const cache = box(2620, 1160, 330, 100, "LlmCache\nsame input = no call", { bg: C.yellow, icons: [["postgresql"]] });
  const calls = box(2620, 1300, 330, 100, "LlmCall\ntokens + $ per call", { bg: C.yellow, icons: [["postgresql"]] });
  const quota = box(2620, 1440, 330, 100, "Quota marks\n\"model out until T\"", { bg: C.yellow, icons: [["redis"]] });
  const bad = box(2180, 1440, 300, 100, "Invalid replies\nout/llm/replies", { bg: C.yellow, size: 17 });
  const ledger = box(2180, 1580, 300, 90, "Spend ledger\nout/spend/ledger.jsonl", { bg: C.yellow, size: 17 });
  arrow(cl, cache, { from: "r", to: "l", tt: 0.5 });
  arrow(cl, calls, { from: "r", to: "l" });
  arrow(cl, quota, { from: "r", to: "l", mid: 2550 });
  arrow(cl, bad);
  arrow(bad, ledger, { dash: true });
  save("03-ai-agents.excalidraw", s);
}

// ---------------------------------------------------------------- 04 make a film (end to end)
{
  const s = scene(iconDir, 41);
  const { box, zone, arrow, header, note } = s;
  header(0, 0, 1640, 120, "Make a film:", "End to end, from your idea to the finished film.\nTwo approvals before any video money is spent: the plan, then the storyboard.\nRed = a retry loop. Every step also writes a PipelineEvent, shown live.");

  const you = box(0, 290, 220, 120, "You", { shape: "ellipse", bg: C.orange });
  const comp = box(320, 300, 280, 100, "Composer\npreset + inputs", { icons: [["lucide-MonitorSmartphone"]] });
  const agent = box(700, 300, 280, 100, "Planning agent\n(see 03)", { bg: C.purple, icons: [["lucide-Bot"]] });
  const card = box(1080, 300, 280, 100, "Plan card\nshots + estimate");
  const ap1 = box(1450, 270, 250, 160, "You approve\nthe plan", { shape: "diamond", bg: C.orange });
  arrow(you, comp, { label: "idea" });
  arrow(comp, agent);
  arrow(agent, card);
  arrow(card, ap1);
  note(1760, 300, "refused above the\npreset's $ cap (402)", {});

  const graph = box(1430, 620, 290, 100, "Build the graph\nnodes + edges", { bg: C.yellow, icons: [["postgresql"]] });
  const ijobs = box(1080, 620, 280, 100, "Image jobs\njob + outbox + hold");
  const refs = box(700, 620, 280, 100, "Character sheets\n+ place plates", { icons: [["googlegemini"]] });
  const kf = box(320, 620, 280, 100, "Keyframes\none per shot", { icons: [["googlegemini"], ["cloudflare"]] });
  const gate = box(0, 620, 240, 100, "Keyframe gate", { bg: C.purple });
  arrow(ap1, graph, { label: "yes" });
  arrow(graph, ijobs);
  arrow(ijobs, refs);
  arrow(refs, kf);
  arrow(kf, gate);
  arrow(gate, kf, { from: "t", to: "t", via: [[120, 580], [460, 580]], color: C.red, label: "redraw (≤ 3)" });

  const ap2 = box(-10, 900, 270, 170, "You approve the\nstoryboard,\nthen Animate", { shape: "diamond", bg: C.orange, size: 17 });
  const route = box(340, 935, 260, 100, "Render route\nby preset + env");
  const veo = box(700, 850, 280, 80, "Veo (Vertex)", { bg: C.grey, icons: [["googlecloud"]], size: 18 });
  const wan = box(700, 945, 280, 80, "Wan 2.2 on Modal", { bg: C.grey, icons: [["lucide-Cpu"]], size: 18 });
  const still = box(700, 1040, 280, 80, "Living still, $0", { bg: C.grey, icons: [["ffmpeg"]], size: 18 });
  const cc = box(1080, 935, 280, 100, "Clip check\nretake, best of 2", { bg: C.purple });
  const br = box(1440, 935, 280, 100, "Bridges\nVeo first + last frame", {});
  arrow(gate, ap2, { label: "storyboard", labelAt: [130, 790] });
  arrow(ap2, route);
  arrow(route, veo, { from: "r", to: "l", mid: 650 });
  arrow(route, wan, { from: "r", to: "l" });
  arrow(route, still, { from: "r", to: "l", mid: 650 });
  arrow(veo, wan, { from: "r", to: "r", via: [[1010, 890], [1010, 985]], color: C.red, dash: true, label: "fails: Wan\nonce", labelAt: [1015, 870] });
  arrow(wan, cc, {});
  arrow(cc, cc, { from: "b", to: "b", ft: 0.25, tt: 0.75, via: [[1150, 1110], [1290, 1110]], color: C.red, label: "retake: another seed", labelAt: [1140, 1120] });
  arrow(cc, br);

  const ed = box(1440, 1260, 280, 100, "Editor\ncut on action, switch cuts", { icons: [["ffmpeg"]], size: 18 });
  const snd = box(1080, 1260, 280, 100, "Sound\nmusic, sfx, ambience, voice", { icons: [["lucide-Music"]], size: 18 });
  const fin = box(700, 1260, 280, 100, "Finish + brand\ngrade, smooth, blur", { icons: [["lucide-Cpu"]], size: 18 });
  const cut = box(340, 1260, 260, 100, "Cut check", { bg: C.purple });
  const film = box(0, 1250, 240, 120, "Your film\n+ run report", { shape: "ellipse", bg: C.orange, size: 18 });
  arrow(br, ed, { label: "assembly job" });
  arrow(ed, snd);
  arrow(snd, fin);
  arrow(fin, cut);
  arrow(cut, film);

  zone(1880, 560, 520, 820, "Stored + shown live", "", Z.yellow, { solid: true });
  const pg = box(1920, 660, 440, 110, "PostgreSQL\nnodes, jobs, verdicts, events", { bg: C.yellow, icons: [["postgresql"]] });
  const st = box(1920, 880, 440, 110, "Object storage\nevery image, clip, the film", { bg: C.yellow, icons: [["minio"]] });
  const rd = box(1920, 1100, 440, 110, "Redis → SSE\nthe page updates live", { bg: C.yellow, icons: [["redis"]] });
  void pg; void st; void rd;
  note(1920, 1260, "the film's nodes and edges decide what\nre-renders: an unchanged recipe hash\nreuses the output (no new spend)", { w: 440 });
  save("04-make-a-film.excalidraw", s);
}

// ---------------------------------------------------------------- 05 life of a job
{
  const s = scene(iconDir, 53);
  const { box, zone, arrow, header, note } = s;
  header(0, 0, 1700, 120, "Life of a job:", "One generation (a keyframe, a clip or the film) from the button to the result.\nSame Idempotency-Key = the same job, never a second one. A failure is never charged.\nJob statuses: queued, running, waiting_quota, succeeded, failed.");

  const btn = box(0, 290, 250, 110, "You press\nGenerate / Animate", { bg: C.orange, size: 18 });
  const tx = box(340, 260, 320, 170, "One transaction:\nJob (queued)\nOutbox (pending)\nCreditEntry (hold)", { bg: C.yellow, icons: [["postgresql"]], size: 18 });
  const relay = box(760, 290, 260, 110, "Outbox relay\nevery 500 ms");
  const q = box(1110, 290, 280, 110, "BullMQ queue\n3 tries, backoff", { icons: [["redis"]] });
  const proc = box(1480, 290, 260, 110, "Processor\nrunning");
  arrow(btn, tx);
  arrow(tx, relay);
  arrow(relay, q, { label: "sent" });
  arrow(q, proc);

  const sub = box(1480, 600, 260, 110, "Submit to provider\nrequest stored", { size: 18 });
  const poll = box(1110, 600, 280, 110, "Poll until done");
  const saveO = box(760, 600, 260, 110, "Save output\noutputKey + hash", { bg: C.yellow, icons: [["minio"]] });
  const done = box(340, 590, 320, 130, "succeeded\ncapture credits,\nlater nodes go stale", { bg: C.green, size: 18 });
  const ev = box(0, 600, 250, 110, "PipelineEvent\n→ Redis → SSE", { bg: C.yellow, icons: [["redis"]], size: 18 });
  arrow(proc, sub);
  arrow(sub, poll);
  arrow(poll, saveO);
  arrow(saveO, done);
  arrow(done, ev);

  const quota = box(1480, 900, 260, 130, "waiting_quota\nfree quota out:\ndelayed, retried", { bg: C.orange, size: 17 });
  const net = box(1110, 900, 280, 130, "Network down\npaused 60 s at a time,\nup to 2 h, no try used", { bg: C.orange, size: 17 });
  const fail = box(760, 900, 260, 130, "failed\nrelease the hold", { bg: "#ffc9c9", stroke: C.red, size: 18 });
  const sweep = box(340, 900, 320, 130, "Sweeper\nrunning > 15 min:\nask the provider again", { size: 17 });
  const cancel = box(0, 900, 250, 130, "Cancel film\ncloses queued\n+ running jobs", { bg: C.orange, size: 17 });
  arrow(proc, quota, { from: "r", to: "r", via: [[1800, 345], [1800, 965]], dash: true, label: "quota", labelAt: [1810, 640] });
  arrow(poll, net, { dash: true, label: "DNS drop" });
  arrow(poll, fail, { from: "b", to: "t", ft: 0.25, dash: true, color: C.red, label: "last try\nor permanent", labelAt: [905, 780] });
  void cancel;

  zone(1960, 200, 640, 860, "Money guards", "every paid call is counted before it can run away", Z.red, { solid: true });
  const guard = box(2000, 300, 560, 220, "modal/guard.py on every GPU app\nspend counted from container start\nretries = 0, startup + run timeouts\nmax 1 container for tests\nrefuses after 2 failed starts", { bg: C.grey, icons: [["lucide-ShieldCheck"]], size: 17 });
  const led = box(2000, 580, 560, 110, "Spend ledger: one line per paid call\nout/spend/ledger.jsonl", { bg: C.yellow, size: 17 });
  box(2000, 750, 560, 130, "Caps: preset $ cap on approve,\nVertex VERTEX_MAX_USD, Claude daily cap,\nGPU budget checked on the guard meter", { bg: C.green, size: 17 });
  arrow(guard, led, { dash: true });
  note(2000, 930, "Veo fails (not a pause, quota or cancel):\nthe shot goes to Wan once, and the job says why", { w: 520 });
  save("05-job-lifecycle.excalidraw", s);
}

// ---------------------------------------------------------------- 06 uploads + library
{
  const s = scene(iconDir, 67);
  const { box, zone, arrow, header, note } = s;
  header(0, 0, 1600, 120, "Uploads + library:", "How your photos, videos and voice get in, are checked, and get reused with @handles.\nFiles go straight from the browser to storage; the API only hands out short-lived URLs.\nPeople in photos need consent first.");

  zone(0, 200, 2140, 560, "Your uploads", "apps/api/src/quickstart/chat.controller.ts + library", Z.orange);
  const you = box(40, 330, 200, 110, "You", { shape: "ellipse", bg: C.orange });
  const up = box(320, 330, 280, 110, "POST /uploads\nUserAsset (uploading)", { icons: [["postgresql"]], size: 18 });
  const put = box(680, 330, 280, 110, "Browser PUTs the file\n(presigned URL, 15 min)", { bg: C.yellow, icons: [["minio"]], size: 18 });
  const comp = box(1040, 330, 260, 110, "complete\nUserAsset ready", { size: 18 });
  const face = box(1380, 260, 280, 100, "Face visible?", { bg: C.purple, sub: "face_check" });
  const vid = box(1380, 420, 280, 110, "Analyse video\nstructure, style, motion", { bg: C.purple, sub: "refvideo", size: 17 });
  const consent = box(1750, 230, 330, 160, "It's me / I have\nthe person's\npermission", { shape: "diamond", bg: C.orange, size: 17 });
  arrow(you, up, { label: "pick a file" });
  arrow(up, put, { label: "upload URL" });
  arrow(put, comp);
  arrow(comp, face, { from: "r", to: "l", label: "photo", labelAt: [1310, 270] });
  arrow(comp, vid, { from: "r", to: "l", label: "video", labelAt: [1310, 470] });
  arrow(face, consent, { label: "yes" });
  note(1380, 580, "a video's analysis runs in the\nbackground (up to 5 min); never\nits likeness, only how it's made.\nRole world_a = your real room\nclip: its audio becomes the voice.", { w: 330 });

  zone(0, 860, 2140, 420, "Library + reuse", "apps/api/src/library", Z.blue);
  const li = box(40, 980, 360, 130, "LibraryItem @handle\nactor, product,\nplace, look", { bg: C.yellow, icons: [["lucide-Library"]], size: 18 });
  const mention = box(500, 990, 300, 110, "\"@maya walks into\nthe cafe\" in the composer", { size: 17 });
  const planner = box(900, 990, 280, 110, "Planner gets the\nphotos as references", { bg: C.purple, size: 17 });
  const pickr = box(1280, 990, 300, 110, "Reference picker\nphotos per shot", { bg: C.purple, sub: "refselect", size: 17 });
  const kf = box(1680, 990, 300, 110, "Keyframes keep\nthe same face", { icons: [["googlegemini"]], size: 18 });
  arrow(consent, li, { from: "b", to: "t", via: [[1915, 820], [220, 820]], label: "save to the library", labelAt: [900, 790] });
  arrow(li, mention);
  arrow(mention, planner);
  arrow(planner, pickr);
  arrow(pickr, kf);

  zone(0, 1380, 2140, 360, "Site media (admin)", "apps/api/src/media + worker media queue", Z.red);
  const adm = box(40, 1490, 260, 110, "Admin uploads", { bg: C.orange });
  const ma = box(380, 1490, 280, 110, "MediaAsset\nuploading → processing", { bg: C.yellow, icons: [["postgresql"]], size: 17 });
  const mq = box(740, 1490, 280, 110, "media queue\nprobe the real type", { icons: [["redis"]], size: 18 });
  const pm = box(1100, 1490, 300, 110, "Poster, preview loop,\nweb MP4", { icons: [["ffmpeg"]], size: 18 });
  const pub = box(1480, 1490, 300, 110, "Showcase films +\npage sections", { bg: C.yellow, size: 18 });
  const site = box(1860, 1490, 240, 110, "Public site", { icons: [["nextdotjs"]] });
  arrow(adm, ma);
  arrow(ma, mq);
  arrow(mq, pm);
  arrow(pm, pub, { label: "ready" });
  arrow(pub, site);
  save("06-uploads-library.excalidraw", s);
}

writeCombined("finalshot-architecture.excalidraw");
