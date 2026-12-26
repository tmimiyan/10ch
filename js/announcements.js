// お知らせ表示と管理者の投稿。既読位置はアカウントごとに保存します。
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { addDoc, collection, doc, onSnapshot, orderBy, query, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { $, firebaseMessage, formatDate, isAdmin, showToast } from "./util.js";
import { initTheme } from "./theme.js";
import { initAccountMenu } from "./account-menu.js?v=20260902-2";
import { compareNoticeTimes } from "./announcements-badge.js?v=20260902-1";

initTheme(); initAccountMenu();
const list = $("#announcement-list"), form = $("#announcement-form"), text = $("#announcement-body"), submit = $("#announcement-submit");
let currentUser = null, stopNotices = null, submitting = false, latestVisibleNotice = null;

async function markRead(user, latest) {
  if (!latest || document.visibilityState !== "visible") return;
  const ref = doc(db, "announcementReads", user.uid);
  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(ref);
    if (compareNoticeTimes(latest, existing.data()?.lastSeenAt || null) > 0) transaction.set(ref, { lastSeenAt: latest });
  });
}

onAuthStateChanged(auth, (user) => {
  stopNotices?.(); currentUser = user; latestVisibleNotice = null;
  if (!user) { location.replace("./login.html"); return; }
  form.hidden = !isAdmin(user);
  stopNotices = onSnapshot(query(collection(db, "announcements"), orderBy("createdAt", "desc")), (snapshot) => {
    list.replaceChildren();
    if (snapshot.empty) { const empty = document.createElement("p"); empty.className = "empty-state"; empty.textContent = "お知らせはまだありません。"; list.append(empty); return; }
    let latest = null;
    for (const entry of snapshot.docs) {
      const notice = entry.data();
      const article = document.createElement("article"); article.className = "reply announcement-item";
      const date = document.createElement("time"); date.className = "announcement-date"; date.textContent = formatDate(notice.createdAt);
      const body = document.createElement("p"); body.className = "post-body"; body.textContent = notice.body || "";
      article.append(date, body); list.append(article);
      if (notice.createdAt && compareNoticeTimes(notice.createdAt, latest) > 0) latest = notice.createdAt;
    }
    latestVisibleNotice = latest;
    markRead(user, latest).catch((error) => console.warn("既読状態を保存できませんでした", error));
  }, (error) => { list.textContent = firebaseMessage(error); });
});

document.addEventListener("visibilitychange", () => {
  if (currentUser && document.visibilityState === "visible") markRead(currentUser, latestVisibleNotice).catch(console.warn);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting || !isAdmin(currentUser)) return;
  const body = text.value.trim();
  if (!body || body.length > 2000) { showToast("お知らせは1〜2000文字で入力してください。"); return; }
  submitting = true; submit.disabled = true;
  try {
    const notice = await addDoc(collection(db, "announcements"), { body, authorId: currentUser.uid, createdAt: serverTimestamp() });
    form.reset();
    showToast("お知らせを投稿しました。");
    // 投稿成功後に通知する。通知失敗時も投稿の再送はしない。
    try {
      const { requestAnnouncementNotification } = await import("./notify-api-mobile.js?v=20260902-2");
      await requestAnnouncementNotification(currentUser, notice.id);
    } catch (error) { console.error("お知らせ通知に失敗しました", error); showToast("投稿しましたが、通知を送信できませんでした。"); }
  } catch (error) { showToast(firebaseMessage(error)); }
  finally { submitting = false; submit.disabled = false; }
});
