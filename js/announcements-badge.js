// 未読数はアカウントの既読位置と、お知らせの投稿日時から計算します。
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, doc, onSnapshot } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";

export function compareNoticeTimes(a, b) {
  if (!a) return -1;
  if (!b) return 1;
  return a.seconds === b.seconds ? a.nanoseconds - b.nanoseconds : a.seconds - b.seconds;
}

export function initAnnouncementsBadge() {
  const actions = document.querySelector(".header-actions");
  if (!actions || actions.querySelector(".announcements-link")) return;
  const link = document.createElement("a");
  link.className = "announcements-link";
  link.href = "./announcements.html";
  link.setAttribute("aria-label", "お知らせ");
  link.title = "お知らせ";
  link.hidden = true;
  const icon = document.createElement("span");
  icon.textContent = "📣";
  icon.setAttribute("aria-hidden", "true");
  const badge = document.createElement("span");
  badge.className = "announcements-badge";
  badge.hidden = true;
  link.append(icon, badge);
  const theme = actions.querySelector(".theme-toggle");
  actions.insertBefore(link, theme || actions.firstChild);
  let stopNotices = null, stopRead = null, notices = [], lastSeen = null;
  function render() {
    const unread = notices.filter((notice) => notice.createdAt && compareNoticeTimes(notice.createdAt, lastSeen) > 0).length;
    badge.hidden = unread === 0;
    badge.textContent = String(unread);
    link.setAttribute("aria-label", unread ? `お知らせ（未読${unread}件）` : "お知らせ");
  }
  onAuthStateChanged(auth, (user) => {
    stopNotices?.(); stopRead?.(); notices = []; lastSeen = null; render();
    link.hidden = !user;
    if (!user) return;
    stopRead = onSnapshot(doc(db, "announcementReads", user.uid), (snapshot) => {
      lastSeen = snapshot.data()?.lastSeenAt || null; render();
    }, (error) => console.warn("お知らせの既読状態を取得できませんでした", error));
    stopNotices = onSnapshot(collection(db, "announcements"), (snapshot) => {
      notices = snapshot.docs.map((entry) => entry.data()); render();
    }, (error) => console.warn("お知らせの未読数を取得できませんでした", error));
  });
}
