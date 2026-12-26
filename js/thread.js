// Thread detail page: reads a thread and writes replies to a Firestore subcollection.
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, doc, getDoc, getDocs, increment, onSnapshot, orderBy, query, serverTimestamp, updateDoc, where, writeBatch } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db, isFirebaseConfigured } from "./firebase.js";
import { removePostImages, uploadPostImages, validateImages } from "./media.js";
import { $, displayName, firebaseMessage, formatDate, isAdmin, showToast } from "./util.js";
import { initTheme } from "./theme.js";
import { getFirstLoginAt, syncPublicProfile } from "./user.js?v=20260902-1";
import { initAccountMenu } from "./account-menu.js?v=20260902-2";
import { createReportButton, initReportInbox } from "./reports.js?v=20260902-1";
import { canCreatePost } from "./account-status.js?v=20260901-1";
import { consumePrivateAccess, requestPrivateAccess } from "./private-thread.js?v=20260902-5";

initTheme();
initAccountMenu();
initReportInbox();
const id = new URLSearchParams(location.search).get("id");
const detail = $("#thread-detail"), replyList = $("#reply-list"), replyForm = $("#reply-form"), replyButton = $("#reply-button");
const deleteThreadButton = $("#delete-thread-button");
const releasePrivateButton = $("#release-private-button");
const imageDialog = $("#image-dialog"), imageDialogImage = $("#image-dialog-image");
let currentUser = null;
let currentUserIsSubAdmin = false;
let currentUserPostingRestricted = false;
let unsubscribeReplies = null;
let unsubscribeRole = null;
let unsubscribeSubAdminList = null;
let subAdminIds = new Set();
let currentThread = null;
let latestReplies = null;
let threadDeleteTimer = null;
let hasScrolledToReportTarget = false;
// A submit event can be fired twice by a rapid tap/click. Keep one shared lock
// for this page so only one Firestore write is in progress at a time.
let isReplySubmitting = false;
const ADMIN_EMAIL = "tomohiro6231@gmail.com";
const ADMIN_AUTHOR_NAME = "管理者";
const ADMIN_AUTHOR_COLOR = "#c026d3";
const defaultReplyButtonLabel = replyButton.textContent.trim();
function isAdminUser(user) { return user?.email?.toLowerCase() === ADMIN_EMAIL; }
function isAdminPost(name, color) { return name === ADMIN_AUTHOR_NAME && color?.toLowerCase() === ADMIN_AUTHOR_COLOR; }
function hasProfileLink(name, visible) { return visible === true || (visible === undefined && name && name !== "名無しさん"); }
function isRecentOwner(post) { return Boolean(currentUser && post && post.authorId === currentUser.uid && post.createdAt?.toMillis && Date.now() - post.createdAt.toMillis() < 5 * 60 * 1000); }
function canDeleteThread(post) { return Boolean(isAdmin(currentUser) || isRecentOwner(post)); }
function canDeleteReply(post) { return Boolean(isAdmin(currentUser) || currentUserIsSubAdmin || isRecentOwner(post)); }
// Editing is intentionally limited to the original author, including for admins.
function canEditReply(reply) { return Boolean(currentUser && reply && reply.authorId === currentUser.uid && reply.createdAt?.toMillis && Date.now() - reply.createdAt.toMillis() < 5 * 60 * 1000); }
function updateThreadDeleteButton() {
  clearTimeout(threadDeleteTimer);
  const administrator = isAdmin(currentUser);
  // Regular users may delete only their own reply-free thread for five minutes.
  const ownEmptyThread = canDeleteThread(currentThread) && currentThread?.replyCount === 0;
  const showButton = administrator || ownEmptyThread;
  deleteThreadButton.hidden = !showButton;
  deleteThreadButton.classList.toggle("button-danger", administrator);
  deleteThreadButton.classList.toggle("user-delete-icon-button", !administrator && ownEmptyThread);
  releasePrivateButton.hidden = !(administrator && currentThread?.isPrivate === true);

  // Hide the regular-user button as soon as the five-minute window expires.
  if (!administrator && ownEmptyThread) {
    const remaining = currentThread.createdAt.toMillis() + 5 * 60 * 1000 - Date.now();
    threadDeleteTimer = setTimeout(updateThreadDeleteButton, Math.max(0, remaining) + 50);
  }
}
function postAuthor(user, name, color) {
  return isAdminUser(user)
    ? { name: ADMIN_AUTHOR_NAME, color: ADMIN_AUTHOR_COLOR }
    : { name: name?.trim() || "名無しさん", color };
}
function lockAuthorInputs(user) {
  const nameInput = $("#reply-author"), colorInput = $("#reply-author-color");
  const locked = isAdminUser(user);
  nameInput.disabled = locked; colorInput.disabled = locked;
  if (locked) { nameInput.value = ADMIN_AUTHOR_NAME; colorInput.value = ADMIN_AUTHOR_COLOR; }
}
function updateReplyButton() {
  const restricted = Boolean(currentUser && currentUserPostingRestricted);
  replyButton.disabled = !currentUser || restricted;
  replyButton.textContent = restricted ? "投稿制限中です" : defaultReplyButtonLabel;
  replyButton.title = restricted ? "このアカウントは現在投稿制限中です。" : "";
}
// Notifications are optional. A missing notification file must never stop the board itself.
void import("./notifications-mobile.js?v=20260902-2")
  .then(({ initNotifications }) => initNotifications(() => currentUser))
  .catch((error) => console.warn("Notification UI is unavailable.", error));

// 通知ファイルが未公開でも、レスの表示・投稿機能は継続する。
const notificationApi = import("./notify-api-mobile.js?v=20260902-1")
  .catch((error) => { console.warn("Notification API is unavailable.", error); return null; });

function requestPostNotification(post) {
  // プライベートスレッド内の投稿は、存在自体を通知しない。
  if (currentThread?.isPrivate === true) return;
  void notificationApi
    .then((api) => api?.requestPostNotification(currentUser, post))
    .catch((error) => console.warn("Notification delivery is unavailable.", error));
}

function syncAuth(user) { currentUser = user; unsubscribeRole?.(); currentUserIsSubAdmin = false; currentUserPostingRestricted = false; if (!user) { location.replace("./login.html"); return; } unsubscribeRole = onSnapshot(doc(db, "profiles", user.uid), (snapshot) => { const profile = snapshot.data(); currentUserIsSubAdmin = profile?.isSubAdmin === true; currentUserPostingRestricted = profile?.postingRestricted === true; updateReplyButton(); updateThreadDeleteButton(); if (latestReplies) renderReplies(latestReplies); }); lockAuthorInputs(user); getFirstLoginAt(user).catch(console.warn); syncPublicProfile(user).catch(console.warn); $(".login-link").hidden = Boolean(user); updateReplyButton(); updateThreadDeleteButton(); $("#login-notice").textContent = `${displayName(user)} として投稿します。`; if (latestReplies) renderReplies(latestReplies); loadThread(); }
onAuthStateChanged(auth, syncAuth);
// 投稿後に設定が変わった場合も、既存のスレッドとレスのアイコンを更新します。
onAuthStateChanged(auth, (user) => {
  unsubscribeSubAdminList?.();
  subAdminIds = new Set();
  refreshAuthorRoleBadges();
  if (!user) return;
  unsubscribeSubAdminList = onSnapshot(query(collection(db, "profiles"), where("isSubAdmin", "==", true)), (snapshot) => {
    subAdminIds = new Set(snapshot.docs.map((profile) => profile.id));
    refreshAuthorRoleBadges();
  }, (error) => console.warn("サブ管理者情報を取得できませんでした。", error));
});
function empty(message) { detail.innerHTML = `<p class="empty-state">${message}</p>`; }
// Timers can be paused while a phone browser is in the background. Re-check visible
// controls periodically as well, so five-minute actions never remain usable on return.
function removeExpiredReplyControls() {
  const now = Date.now();
  document.querySelectorAll(".reply-actions[data-actions-expires-at]").forEach((actions) => {
    if (Number(actions.dataset.actionsExpiresAt) <= now) actions.remove();
  });
  document.querySelectorAll(".reply-edit[data-edit-expires-at]").forEach((button) => {
    if (Number(button.dataset.editExpiresAt) <= now) button.remove();
  });
}
setInterval(removeExpiredReplyControls, 10_000);
// Reply cards are rendered after the browser has processed the URL hash, so scroll once
// after Firestore supplies the requested card.
function scrollToReportTarget() { if (hasScrolledToReportTarget || !location.hash) return; const target = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (target) { hasScrolledToReportTarget = true; requestAnimationFrame(() => target.scrollIntoView({ block: "center" })); } }
// 役職変更時は画像だけ更新し、編集中のレスや入力内容を再描画しません。
function updateAuthorRoleBadge(author, administrator, subAdmin) {
  const role = administrator ? "admin" : subAdmin ? "subadmin" : "";
  const existing = author.querySelector(".author-role-badge");
  if (existing?.dataset.badgeRole === role) return;
  existing?.remove();
  if (!role) return;
  const badge = document.createElement("img");
  badge.className = "author-role-badge";
  badge.dataset.badgeRole = role;
  badge.src = administrator ? "./assets/admin-badge.png" : "./assets/subadmin-badge.png";
  badge.alt = administrator ? "管理者" : "サブ管理者";
  badge.title = badge.alt;
  author.append(badge);
}
function refreshAuthorRoleBadges() {
  document.querySelectorAll(".role-aware-author").forEach((author) => {
    updateAuthorRoleBadge(author, author.dataset.adminPost === "true", subAdminIds.has(author.dataset.authorId));
  });
}
// 管理者・サブ管理者の表示名の横に、対応する画像を小さく表示します。
function authorNode(name, color, authorId, profileVisible, authorIsSubAdmin = false) {
  const linked = hasProfileLink(name, profileVisible) && authorId;
  const author = document.createElement(linked ? "a" : "span");
  author.textContent = name || "名無しさん";
  author.classList.add("role-aware-author");
  author.dataset.authorId = authorId || "";
  if (linked) author.href = `./profile.html?uid=${encodeURIComponent(authorId)}`;
  if (/^#[0-9a-f]{6}$/i.test(color || "")) author.style.color = color;
  const administrator = isAdminPost(name, color);
  author.dataset.adminPost = String(administrator);
  updateAuthorRoleBadge(author, administrator, Boolean(authorId && subAdminIds.has(authorId)));
  return author;
}
function isFirstThreeDays(firstLoginAt) { return firstLoginAt?.toMillis && Date.now() - firstLoginAt.toMillis() < 3 * 24 * 60 * 60 * 1000; }
function appendLinkedText(element, text) { const urlPattern = /(https?:\/\/[^\s<>]+)/g; const trailingPunctuation = /[),.、。！？]+$/; String(text).split(urlPattern).forEach((part) => { if (!part) return; if (!/^https?:\/\//.test(part)) { element.append(document.createTextNode(part)); return; } const url = part.replace(trailingPunctuation, ""); element.append(document.createElement("a")); const link = element.lastElementChild; link.href = url; link.textContent = url; link.target = "_blank"; link.rel = "noopener noreferrer"; if (url !== part) element.append(document.createTextNode(part.slice(url.length))); }); }
function imageRecords(post) { const paths = Array.isArray(post.imagePaths) ? post.imagePaths : (post.imagePath ? [post.imagePath] : []); return paths.filter((path) => typeof path === "string").map((path) => ({ path })); }
function openImage(url, alt) { imageDialogImage.src = url; imageDialogImage.alt = alt; imageDialog.showModal(); }
function postImages(urls, legacyUrl) { const candidates = Array.isArray(urls) ? urls : (legacyUrl ? [legacyUrl] : []); const container = document.createElement("div"); container.className = "post-images"; candidates.slice(0, 3).forEach((url, index) => { if (typeof url !== "string") return; try { if (new URL(url).protocol !== "https:") return; } catch { return; } const image = document.createElement("img"); const alt = `投稿に添付された画像 ${index + 1}`; image.className = "post-image"; image.src = url; image.alt = alt; image.loading = "lazy"; image.tabIndex = 0; image.setAttribute("role", "button"); image.setAttribute("aria-label", `${alt}を拡大表示`); image.addEventListener("click", () => openImage(url, alt)); image.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openImage(url, alt); } }); container.append(image); }); return container.childElementCount ? container : null; }
async function deleteReply(replyId, reply) { if (!canDeleteReply(reply) || !id || !confirm("このレスを削除しますか？")) return; try { const threadRef = doc(db, "threads", id); const batch = writeBatch(db); batch.delete(doc(threadRef, "replies", replyId)); batch.update(threadRef, { replyCount: increment(-1) }); await batch.commit(); // Storage permits the original uploader and the main administrator. A sub-admin can still remove the Firestore post.
    if (isAdmin(currentUser) || reply.authorId === currentUser?.uid) await removePostImages(imageRecords(reply)); showToast("レスを削除しました。"); } catch (error) { showToast(firebaseMessage(error)); } }
function replyEditForm(replyId, reply) {
  const form = document.createElement("form");
  form.className = "reply-edit-form stack-form";
  form.hidden = true;
  const label = document.createElement("label"); label.textContent = "レス本文を編集";
  const textarea = document.createElement("textarea"); textarea.maxLength = 2000; textarea.value = reply.body || ""; textarea.setAttribute("aria-label", "レス本文を編集");
  const controls = document.createElement("div"); controls.className = "reply-edit-controls";
  const save = document.createElement("button"); save.type = "submit"; save.className = "button button-primary"; save.textContent = "保存";
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "button button-ghost"; cancel.textContent = "キャンセル";
  cancel.addEventListener("click", () => { form.hidden = true; textarea.value = reply.body || ""; });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!canEditReply(reply) || !id) { showToast("レスを編集できる時間を過ぎました。"); form.hidden = true; return; }
    const body = textarea.value.trim();
    if (!body && !imageRecords(reply).length) { showToast("本文または画像を入力してください。"); return; }
    save.disabled = true;
    try { await updateDoc(doc(db, "threads", id, "replies", replyId), { body, updatedAt: serverTimestamp() }); showToast("レスを編集しました。"); form.hidden = true; }
    catch (error) { showToast(firebaseMessage(error)); }
    finally { save.disabled = false; }
  });
  controls.append(save, cancel); form.append(label, textarea, controls);
  return { form, textarea };
}
function replyNode(reply, number, replyId) {
  const article = document.createElement("article"); article.className = "reply"; article.id = `reply-${replyId}`;
  const meta = document.createElement("div"); meta.className = "reply-meta";
  const author = authorNode(reply.authorName, reply.authorColor, reply.authorId, reply.authorProfileVisible, reply.authorIsSubAdmin);
  meta.append(`#${number}  `, author); if (isFirstThreeDays(reply.authorFirstLoginAt)) meta.append(" 🍀"); meta.append(`　${formatDate(reply.createdAt)}`); if (reply.updatedAt?.toDate) { const edited = document.createElement("span"); edited.className = "post-edited-label"; edited.textContent = "（編集済）"; meta.append(edited); } article.append(meta);
  if (reply.body) { const body = document.createElement("p"); body.className = "post-body"; appendLinkedText(body, reply.body); article.append(body); }
  const images = postImages(reply.imageUrls, reply.imageUrl); if (images) article.append(images);
  article.append(createReportButton({ type: "reply", threadId: id, replyId, authorName: reply.authorName, preview: reply.body }));
  const editable = canEditReply(reply), deletable = canDeleteReply(reply);
  if (editable || deletable) {
    const actions = document.createElement("div"); actions.className = "reply-actions";
    const editor = editable ? replyEditForm(replyId, reply) : null;
    if (editable) {
      const edit = document.createElement("button"); edit.className = "reply-edit profile-edit-button"; edit.type = "button"; edit.textContent = "✏️"; edit.setAttribute("aria-label", "レスを編集"); edit.title = "レスを編集"; edit.dataset.editExpiresAt = String(reply.createdAt.toMillis() + 5 * 60 * 1000);
      edit.addEventListener("click", () => { editor.form.hidden = false; editor.textarea.focus(); }); actions.append(edit);
    }
    if (deletable) {
      const administrator = isAdmin(currentUser); const button = document.createElement("button"); button.className = `button reply-delete delete-icon-button ${administrator ? "button-danger" : "user-delete-icon-button"}`; button.type = "button"; button.setAttribute("aria-label", "レスを削除"); button.title = "レスを削除";
      const icon = document.createElement("i"); icon.className = "fas fa-trash"; icon.setAttribute("aria-hidden", "true"); button.append(icon); button.addEventListener("click", () => deleteReply(replyId, reply)); actions.append(button);
    }
    article.append(actions); if (editor) article.append(editor.form);
    // A regular user's delete and edit controls disappear together after five minutes.
    if (!isAdmin(currentUser) && !currentUserIsSubAdmin && reply.createdAt?.toMillis) { const remaining = reply.createdAt.toMillis() + 5 * 60 * 1000 - Date.now(); actions.dataset.actionsExpiresAt = String(reply.createdAt.toMillis() + 5 * 60 * 1000); setTimeout(() => { actions.remove(); editor?.form.remove(); }, Math.max(0, remaining) + 50); }
    // Admins retain deletion, but their own edit action still has the five-minute limit.
    else if (editable && reply.createdAt?.toMillis) { const remaining = reply.createdAt.toMillis() + 5 * 60 * 1000 - Date.now(); setTimeout(() => { actions.querySelector(".reply-edit")?.remove(); editor?.form.remove(); }, Math.max(0, remaining) + 50); }
  }
  return article;
}
function renderReplies(snapshot) { latestReplies = snapshot; replyList.replaceChildren(); $("#reply-count").textContent = `${snapshot.size} 件`; if (!snapshot.size) { replyList.innerHTML = '<p class="empty-state">まだレスはありません。最初のレスを投稿しよう。</p>'; return; } let number = 1; snapshot.forEach((reply) => replyList.append(replyNode(reply.data(), number++, reply.id))); scrollToReportTarget(); }
async function loadThread() {
  if (!id) { empty("スレッドが指定されていません。"); return; }
  if (!isFirebaseConfigured) { empty("Firebase の設定後にスレッドを表示します。"); return; }
  try {
    const threadRef = doc(db, "threads", id); const snapshot = await getDoc(threadRef);
    if (!snapshot.exists()) { empty("このスレッドは見つかりませんでした。"); return; }
    const thread = snapshot.data();
    if (thread.isPrivate === true) {
      const fromReport = new URLSearchParams(location.search).get("adminReport") === "1";
      const adminReportAccess = fromReport && isAdmin(currentUser);
      const justUnlockedFromHome = consumePrivateAccess(id);
      if (!adminReportAccess && !justUnlockedFromHome && !await requestPrivateAccess({ ...thread, id }, currentUser)) { location.replace("./index.html"); return; }
    }
    currentThread = thread; updateThreadDeleteButton(); document.title = `${thread.title} | 10ちゃんねる`;
    detail.replaceChildren(); detail.id = "thread-top"; const title = document.createElement("h1"); title.textContent = thread.title; const meta = document.createElement("div"); meta.className = "thread-meta"; meta.append(authorNode(thread.authorName, thread.authorColor, thread.authorId, thread.authorProfileVisible, thread.authorIsSubAdmin), `　${formatDate(thread.createdAt)}`); detail.append(title, meta); if (thread.firstPost) { const body = document.createElement("p"); body.className = "post-body"; appendLinkedText(body, thread.firstPost); detail.append(body); } const images = postImages(thread.imageUrls, thread.imageUrl); if (images) detail.append(images); detail.append(createReportButton({ type: "thread", threadId: id, authorName: thread.authorName, preview: thread.firstPost || thread.title })); scrollToReportTarget();
    // onSnapshot receives the current replies first, then pushes every later update from other accounts.
    const repliesQuery = query(collection(threadRef, "replies"), orderBy("createdAt", "asc"));
    unsubscribeReplies = onSnapshot(repliesQuery, renderReplies, (error) => showToast(firebaseMessage(error)));
  } catch (error) { empty(firebaseMessage(error)); }
}
async function deleteThread() { const administrator = isAdmin(currentUser); const ownEmptyThread = canDeleteThread(currentThread) && currentThread?.replyCount === 0; if ((!administrator && !ownEmptyThread) || !id || !currentThread || !confirm(administrator ? "このスレッドと全レスを削除しますか？この操作は取り消せません。" : "このスレッドを削除しますか？")) return; deleteThreadButton.disabled = true; try { const threadRef = doc(db, "threads", id); if (administrator) { const replies = await getDocs(query(collection(threadRef, "replies"), orderBy("createdAt", "asc"))); const imageRecordsToRemove = [currentThread, ...replies.docs.map((reply) => reply.data())].flatMap(imageRecords); const refs = [...replies.docs.map((reply) => reply.ref), threadRef]; for (let start = 0; start < refs.length; start += 450) { const batch = writeBatch(db); refs.slice(start, start + 450).forEach((ref) => batch.delete(ref)); await batch.commit(); } await removePostImages(imageRecordsToRemove).catch(console.warn); } else { const batch = writeBatch(db); batch.delete(threadRef); await batch.commit(); await removePostImages(imageRecords(currentThread)).catch(console.warn); } unsubscribeReplies?.(); location.replace("./index.html"); } catch (error) { showToast(firebaseMessage(error)); deleteThreadButton.disabled = false; } }
// Protect against a duplicated script tag left by an accidental partial deploy.
// The marker is on the form, so it works even when two module versions load.
if (!replyForm.dataset.submitHandlerAttached) {
  replyForm.dataset.submitHandlerAttached = "true";
  replyForm.addEventListener("submit", async (event) => { event.preventDefault(); if (isReplySubmitting) return; if (!currentUser) { showToast("投稿にはログインが必要です。"); location.href = "./login.html"; return; } const body = $("#reply-body").value.trim(); const inputAuthorName = $("#reply-author").value.trim(); if (!isAdminUser(currentUser) && inputAuthorName.includes("👑")) { showToast("王冠の絵文字は管理者専用です。"); return; } const author = postAuthor(currentUser, inputAuthorName, $("#reply-author-color").value); const authorProfileVisible = isAdminUser(currentUser) || Boolean(inputAuthorName && inputAuthorName !== "名無しさん"); const imageFiles = [...$("#reply-image").files]; if ((!body && !imageFiles.length) || !id) { showToast("本文または画像を入力してください。"); return; } const imageError = validateImages(imageFiles); if (imageError) { showToast(imageError); return; } try { if (!await canCreatePost(currentUser)) return; } catch (error) { showToast(firebaseMessage(error)); return; } isReplySubmitting = true; replyButton.disabled = true; let images = []; try { const firstLoginAt = await getFirstLoginAt(currentUser); const authorIsSubAdmin = (await getDoc(doc(db, "profiles", currentUser.uid))).data()?.isSubAdmin === true; const threadRef = doc(db, "threads", id); images = await uploadPostImages(imageFiles, currentUser.uid); const replyRef = doc(collection(threadRef, "replies")); const batch = writeBatch(db); batch.set(replyRef, { body, authorId: currentUser.uid, authorName: author.name, authorColor: author.color, authorProfileVisible, authorIsSubAdmin, authorFirstLoginAt: firstLoginAt, imageUrls: images.map((image) => image.url), imagePaths: images.map((image) => image.path), imageUrl: images[0]?.url || null, createdAt: serverTimestamp(), }); batch.update(threadRef, { replyCount: increment(1) }); await batch.commit(); requestPostNotification({ type: "reply", threadId: id, replyId: replyRef.id }); replyForm.reset(); lockAuthorInputs(currentUser); } catch (error) { await removePostImages(images).catch(console.warn); showToast(firebaseMessage(error)); } finally { isReplySubmitting = false; replyButton.disabled = false; } });
}
async function releasePrivateThread() {
  if (!isAdmin(currentUser) || !id || !currentThread?.isPrivate || !confirm("プライベート化を解除しますか？この操作は元に戻せません。")) return;
  releasePrivateButton.disabled = true;
  try {
    await updateDoc(doc(db, "threads", id), { isPrivate: false, privateReleased: true, privatePasswordHash: "" });
    currentThread = { ...currentThread, isPrivate: false, privateReleased: true, privatePasswordHash: "" };
    updateThreadDeleteButton();
    showToast("プライベート化を解除しました。");
  } catch (error) { showToast(firebaseMessage(error)); releasePrivateButton.disabled = false; }
}
deleteThreadButton.addEventListener("click", deleteThread);
releasePrivateButton.addEventListener("click", releasePrivateThread);
window.addEventListener("pagehide", () => { unsubscribeReplies?.(); unsubscribeRole?.(); unsubscribeSubAdminList?.(); });
$("#image-dialog-close").addEventListener("click", () => imageDialog.close());
imageDialog.addEventListener("click", (event) => { if (event.target === imageDialog) imageDialog.close(); });
