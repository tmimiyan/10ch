// お知らせ表示と管理者の投稿。既読位置はアカウントごとに保存します。
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { addDoc, collection, deleteDoc, doc, getDoc, onSnapshot, orderBy, query, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { $, firebaseMessage, formatDate, isAdmin, showToast } from "./util.js";
import { initTheme } from "./theme.js";
import { initAccountMenu } from "./account-menu.js?v=20260902-2";
import { compareNoticeTimes } from "./announcements-badge.js?v=20260902-1";

initTheme(); initAccountMenu();
const list = $("#announcement-list"), form = $("#announcement-form"), text = $("#announcement-body"), submit = $("#announcement-submit");
let currentUser = null, stopNotices = null, submitting = false, latestVisibleNotice = null, authGeneration = 0;

async function markRead(user, latest) {
  if (!latest || document.visibilityState !== "visible") return;
  const ref = doc(db, "announcementReads", user.uid);
  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(ref);
    if (compareNoticeTimes(latest, existing.data()?.lastSeenAt || null) > 0) transaction.set(ref, { lastSeenAt: latest });
  });
}

onAuthStateChanged(auth, async (user) => {
  const generation = ++authGeneration;
  stopNotices?.(); currentUser = user; latestVisibleNotice = null;
  if (!user) { location.replace("./login.html"); return; }
  form.hidden = !isAdmin(user);
  let readAtOpen;
  try {
    // ページを開いた時点の既読位置を固定し、その回の表示中は赤い丸を残します。
    readAtOpen = (await getDoc(doc(db, "announcementReads", user.uid))).data()?.lastSeenAt || null;
  } catch (error) {
    if (generation === authGeneration) list.textContent = firebaseMessage(error);
    return;
  }
  if (generation !== authGeneration) return;
  stopNotices = onSnapshot(query(collection(db, "announcements"), orderBy("createdAt", "desc")), (snapshot) => {
    list.replaceChildren();
    if (snapshot.empty) { const empty = document.createElement("p"); empty.className = "empty-state"; empty.textContent = "お知らせはまだありません。"; list.append(empty); return; }
    let latest = null;
    for (const entry of snapshot.docs) {
      const notice = entry.data();
      const article = document.createElement("article"); article.className = "reply announcement-item";
      const date = document.createElement("time"); date.className = "announcement-date"; date.textContent = formatDate(notice.createdAt);
      const body = document.createElement("p"); body.className = "post-body"; body.textContent = notice.body || "";
      article.append(date, body);
      if (notice.createdAt && compareNoticeTimes(notice.createdAt, readAtOpen) > 0) {
        const unread = document.createElement("span"); unread.className = "announcement-unread-dot"; unread.setAttribute("aria-label", "未読のお知らせ"); unread.title = "未読"; article.append(unread);
      }
      if (isAdmin(user)) {
        const remove = document.createElement("button"); remove.type = "button"; remove.className = "announcement-delete"; remove.textContent = "削除"; remove.setAttribute("aria-label", "このお知らせを削除");
        remove.addEventListener("click", async () => {
          if (!isAdmin(auth.currentUser) || !confirm("このお知らせを削除しますか？この操作は取り消せません。")) return;
          remove.disabled = true;
          try { await deleteDoc(entry.ref); showToast("お知らせを削除しました。"); }
          catch (error) { showToast(firebaseMessage(error)); remove.disabled = false; }
        });
        article.append(remove);
      }
      list.append(article);
      if (notice.createdAt && compareNoticeTimes(notice.createdAt, latest) > 0) latest = notice.createdAt;
    }
    latestVisibleNotice = latest;
    markRead(user, latest).catch((error) => console.warn("既読状態を保存できませんでした", error));
  }, (error) => { list.textContent = firebaseMessage(error); });
});

document.addEventListener("visibilitychange", () => {
  if (currentUser && document.visibilityState === "visible") markRead(currentUser, latestVisibleNotice).catch(console.warn);
});

// 戻る／進むでブラウザの保存済み画面が復元された場合も、既読状態を取得し直す。
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });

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
      const { requestAnnouncementNotification } = await import("./notify-api-mobile.js?v=20260902-3");
      const result = await requestAnnouncementNotification(currentUser, notice.id);
      if (result?.skipped === "global-disabled") showToast("投稿しました。全体通知がOFFのため通知は送信していません。");
      else if (result?.skipped === "all-disabled") showToast("投稿しました。通知対象の端末がありません。");
      else if (result?.failedCount > 0) showToast(`投稿しました。${result.acceptedCount}件は受付されましたが、${result.failedCount}件は確認できませんでした。`);
    } catch (error) { console.error("お知らせ通知の受付結果を確認できませんでした", error); showToast("投稿しました。通知の受付結果を確認できませんでした。届いている場合もあります。"); }
  } catch (error) { showToast(firebaseMessage(error)); }
  finally { submitting = false; submit.disabled = false; }
});
