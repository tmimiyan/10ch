// Post reporting and the administrator-only report inbox.
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, doc, onSnapshot, orderBy, query, serverTimestamp, setDoc, writeBatch } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { firebaseMessage, isAdmin, showToast } from "./util.js";

let inboxStarted = false;

function reportKey(target) {
  return `${target.type}:${target.threadId}:${target.replyId || ""}`;
}

function reportDocumentId(user, target) {
  // Firebase Auth UIDs and Firestore auto IDs contain no slash, so this is a safe document ID.
  return `${user.uid}__${target.type}__${target.threadId}__${target.replyId || "thread"}`;
}

function reportLink(target) {
  const hash = target.type === "reply" && target.replyId ? `#reply-${encodeURIComponent(target.replyId)}` : "#thread-top";
  // 管理者の通報一覧からは、プライベートスレッドでもパスワード不要で確認できる。
  return `./thread.html?id=${encodeURIComponent(target.threadId)}&adminReport=1${hash}`;
}

function textPreview(value) {
  const text = String(value || "").trim() || "（画像のみの投稿）";
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

// Exported so the thread page can place one compact text button on each post.
export function createReportButton(target) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "post-report-button";
  button.textContent = "通報";
  button.setAttribute("aria-label", "この投稿を管理者へ通報");
  button.addEventListener("click", async () => {
    const user = auth.currentUser;
    if (!user) { showToast("通報にはログインが必要です。"); return; }
    button.disabled = true;
    try {
      await setDoc(doc(db, "reports", reportDocumentId(user, target)), {
        type: target.type,
        threadId: target.threadId,
        replyId: target.replyId || "",
        reporterId: user.uid,
        authorName: String(target.authorName || "名無しさん").slice(0, 24),
        preview: textPreview(target.preview),
        createdAt: serverTimestamp(),
        resolvedAt: null,
      });
      showToast("通報が完了しました");
    } catch (error) {
      // A repeat report reaches the update rule, which is intentionally denied.
      if (error?.code === "permission-denied") showToast("この投稿はすでに通報済みです。");
      else showToast(firebaseMessage(error));
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

async function resolveReports(refs) {
  // A batch is limited to 500 writes. Split defensively in case one post is widely reported.
  for (let start = 0; start < refs.length; start += 450) {
    const batch = writeBatch(db);
    refs.slice(start, start + 450).forEach((ref) => batch.update(ref, { resolvedAt: serverTimestamp() }));
    await batch.commit();
  }
}

function renderInbox(list, badge, snapshot) {
  const grouped = new Map();
  snapshot.forEach((entry) => {
    const report = entry.data();
    if (report.resolvedAt || !report.threadId || !["thread", "reply"].includes(report.type)) return;
    const key = reportKey(report);
    const item = grouped.get(key) || { report, count: 0, refs: [] };
    item.count += 1;
    item.refs.push(entry.ref);
    grouped.set(key, item);
  });
  const reports = [...grouped.values()];
  badge.hidden = reports.length === 0;
  badge.textContent = String(reports.length);
  list.replaceChildren();
  if (!reports.length) { const empty = document.createElement("p"); empty.className = "report-empty"; empty.textContent = "通報された投稿はありません。"; list.append(empty); return; }
  reports.forEach(({ report, count, refs }) => {
    const link = document.createElement("a");
    link.className = "report-item";
    link.href = reportLink(report);
    const meta = document.createElement("span"); meta.className = "report-item-meta"; meta.textContent = `${report.type === "reply" ? "レス" : "スレッド"}・${report.authorName || "名無しさん"}・通報 ${count} 件`;
    const preview = document.createElement("span"); preview.className = "report-item-preview"; preview.textContent = textPreview(report.preview);
    link.append(meta, preview); list.append(link);
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      if (link.dataset.resolving) return;
      link.dataset.resolving = "true";
      link.classList.add("is-resolving");
      try { await resolveReports(refs); }
      catch (error) { showToast(firebaseMessage(error)); link.dataset.resolving = ""; link.classList.remove("is-resolving"); return; }
      location.href = link.href;
    });
  });
}

// Insert the administrator inbox into the shared header without duplicating page markup.
export function initReportInbox() {
  if (inboxStarted) return;
  inboxStarted = true;
  const actions = document.querySelector(".header-actions");
  if (!actions) return;
  const center = document.createElement("div"); center.className = "report-center"; center.hidden = true;
  const toggle = document.createElement("button"); toggle.type = "button"; toggle.className = "report-inbox-button"; toggle.setAttribute("aria-label", "通報一覧"); toggle.title = "通報一覧"; toggle.textContent = "ⓘ";
  const badge = document.createElement("span"); badge.className = "report-badge"; badge.hidden = true; toggle.append(badge);
  const panel = document.createElement("section"); panel.className = "report-inbox-panel"; panel.hidden = true;
  const heading = document.createElement("h2"); heading.textContent = "通報された投稿";
  const list = document.createElement("div"); list.className = "report-inbox-list";
  panel.append(heading, list); center.append(toggle, panel);
  actions.insertBefore(center, actions.querySelector(".theme-toggle") || actions.firstChild);
  toggle.addEventListener("click", (event) => { event.stopPropagation(); panel.hidden = !panel.hidden; toggle.setAttribute("aria-expanded", String(!panel.hidden)); });
  panel.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", (event) => { if (!center.contains(event.target)) { panel.hidden = true; toggle.setAttribute("aria-expanded", "false"); } });

  let stopReports = null;
  onAuthStateChanged(auth, (user) => {
    stopReports?.(); stopReports = null; panel.hidden = true;
    if (!isAdmin(user)) { center.hidden = true; return; }
    center.hidden = false;
    stopReports = onSnapshot(query(collection(db, "reports"), orderBy("createdAt", "desc")), (snapshot) => renderInbox(list, badge, snapshot), (error) => console.warn("Could not load reports.", error));
  });
}
