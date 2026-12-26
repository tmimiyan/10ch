// Home page: authenticates users, creates threads, and lists/searches Firestore data.
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { addDoc, collection, doc, getDoc, getDocs, limit, onSnapshot, orderBy, query, serverTimestamp, where } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db, isFirebaseConfigured } from "./firebase.js";
import { removePostImages, uploadPostImages, validateImages } from "./media.js";
import { $, displayName, firebaseMessage, formatDate, showToast } from "./util.js";
import { initTheme } from "./theme.js";
import { getFirstLoginAt, syncPublicProfile } from "./user.js?v=20260902-1";
import { initAccountMenu } from "./account-menu.js?v=20260902-2";
import { initReportInbox } from "./reports.js?v=20260902-1";
import { canCreatePost } from "./account-status.js?v=20260901-1";
import { grantPrivateAccess, passwordHash, requestPrivateAccess } from "./private-thread.js?v=20260902-5";

initTheme();
initAccountMenu();
initReportInbox();
const list = $("#thread-list"), form = $("#thread-form"), createButton = $("#create-thread-button");
let currentUser = null;
let currentUserPostingRestricted = false;
let unsubscribeAccountStatus = null;
let unsubscribeSubAdminList = null;
let subAdminIds = new Set();
const defaultCreateButtonLabel = createButton.textContent.trim();
const ADMIN_EMAIL = "tomohiro6231@gmail.com";
const ADMIN_AUTHOR_NAME = "管理者";
const ADMIN_AUTHOR_COLOR = "#c026d3";
const privateToggle = $("#thread-private"), privatePasswordInput = $("#thread-private-password");

privateToggle.addEventListener("change", () => {
  privatePasswordInput.disabled = !privateToggle.checked;
  privatePasswordInput.required = privateToggle.checked;
  if (!privateToggle.checked) privatePasswordInput.value = "";
  if (privateToggle.checked) privatePasswordInput.focus();
});

function isAdminUser(user) { return user?.email?.toLowerCase() === ADMIN_EMAIL; }
function isAdminPost(post) { return post?.authorName === ADMIN_AUTHOR_NAME && post?.authorColor?.toLowerCase() === ADMIN_AUTHOR_COLOR; }
function isSubAdminPost(post) { return Boolean(post?.authorId && subAdminIds.has(post.authorId) && !isAdminPost(post)); }

// 役職が変わったときは画像だけ更新し、スレッドの表示や入力中の内容には触れません。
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
  list.querySelectorAll(".thread-author").forEach((author) => {
    updateAuthorRoleBadge(author, author.dataset.adminPost === "true", subAdminIds.has(author.dataset.authorId));
  });
}
function hasProfileLink(post) { return post?.authorProfileVisible === true || (post?.authorProfileVisible === undefined && post?.authorName && post.authorName !== "名無しさん"); }
function postAuthor(user, name, color) {
  return isAdminUser(user)
    ? { name: ADMIN_AUTHOR_NAME, color: ADMIN_AUTHOR_COLOR }
    : { name: name?.trim() || "名無しさん", color };
}
function lockAuthorInputs(user) {
  const nameInput = $("#thread-author"), colorInput = $("#thread-author-color");
  const locked = isAdminUser(user);
  nameInput.disabled = locked; colorInput.disabled = locked;
  if (locked) { nameInput.value = ADMIN_AUTHOR_NAME; colorInput.value = ADMIN_AUTHOR_COLOR; }
}
// Notifications are optional. A missing notification file must never stop the board itself.
void import("./notifications-mobile.js?v=20260902-2")
  .then(({ initNotifications }) => initNotifications(() => currentUser))
  .catch((error) => console.warn("Notification UI is unavailable.", error));

// 通知用ファイルが未公開・一時的に取得失敗しても、掲示板本体は止めない。
// ページ表示直後から先読みするため、投稿時には通常読み込み済みになる。
const notificationApi = import("./notify-api-mobile.js?v=20260902-1")
  .catch((error) => { console.warn("Notification API is unavailable.", error); return null; });

async function requestPostNotification(post) {
  try {
    const api = await notificationApi;
    if (api) await api.requestPostNotification(currentUser, post);
  } catch (error) {
    // 通知の一時的な失敗で、投稿そのものは失敗させない。
    console.warn("Notification delivery is unavailable.", error);
  }
}

function updateCreateButton() {
  const restricted = Boolean(currentUser && currentUserPostingRestricted);
  createButton.disabled = !currentUser || restricted;
  createButton.textContent = restricted ? "投稿制限中です" : defaultCreateButtonLabel;
  createButton.title = restricted ? "このアカウントは現在投稿制限中です。" : (currentUser ? "" : "ログイン後に作成できます");
}

function syncAuth(user) {
  currentUser = user;
  unsubscribeAccountStatus?.(); currentUserPostingRestricted = false;
  if (!user) {
    location.replace("./login.html");
    return;
  }
  lockAuthorInputs(user);
  getFirstLoginAt(user).catch(console.warn);
  $(".login-link").hidden = Boolean(user);
  syncPublicProfile(user).catch(console.warn);
  unsubscribeAccountStatus = onSnapshot(doc(db, "profiles", user.uid), (snapshot) => { currentUserPostingRestricted = snapshot.data()?.postingRestricted === true; updateCreateButton(); });
  updateCreateButton();
  loadThreads();
}
onAuthStateChanged(auth, syncAuth);
// 投稿当時の役職ではなく、現在のサブ管理者設定をリアルタイムに反映します。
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

function renderThreads(threads) {
  list.replaceChildren(); $("#thread-count").textContent = `${threads.length} 件のスレッド`;
  if (!threads.length) { list.innerHTML = '<p class="empty-state">該当するスレッドはありません。</p>'; return; }
  const template = $("#thread-card-template");
  threads.forEach(({ id, ...thread }) => {
    const node = template.content.cloneNode(true); const link = $(".thread-card-link", node);
    link.href = `./thread.html?id=${encodeURIComponent(id)}`;
    const privateThread = thread.isPrivate === true;
    $(".thread-title", node).textContent = privateThread ? `🔒 ${thread.title}` : thread.title;
    $(".thread-preview", node).textContent = privateThread ? "このスレッドはプライベートです" : (thread.firstPost || (thread.imageUrls?.length || thread.imageUrl ? "画像付きの投稿" : ""));
    if (privateThread) link.addEventListener("click", async (event) => {
      event.preventDefault();
      if (await requestPrivateAccess({ ...thread, id }, currentUser)) { grantPrivateAccess(id); location.href = link.href; }
    });
    const author = $(".thread-author", node); author.textContent = thread.authorName || "名無しさん";
    author.dataset.authorId = thread.authorId || "";
    author.dataset.adminPost = String(isAdminPost(thread));
    if (hasProfileLink(thread) && thread.authorId) author.href = `./profile.html?uid=${encodeURIComponent(thread.authorId)}`;
    else { author.removeAttribute("href"); author.classList.add("is-anonymous"); }
    updateAuthorRoleBadge(author, isAdminPost(thread), isSubAdminPost(thread));
    if (/^#[0-9a-f]{6}$/i.test(thread.authorColor || "")) author.style.color = thread.authorColor;
    $(".thread-date", node).textContent = formatDate(thread.createdAt);
    $(".thread-replies", node).textContent = `レス ${thread.replyCount || 0}`;
    list.append(node);
  });
}

async function loadThreads(keyword = "") {
  if (!isFirebaseConfigured) { list.innerHTML = '<p class="empty-state">Firebase の設定後にスレッドを表示します。</p>'; return; }
  list.innerHTML = '<p class="empty-state">読み込み中…</p>';
  try {
    const ref = collection(db, "threads"); const normalized = keyword.trim().toLocaleLowerCase("ja-JP");
    const q = normalized ? query(ref, orderBy("titleLower"), where("titleLower", ">=", normalized), where("titleLower", "<=", `${normalized}\uf8ff`), limit(30)) : query(ref, orderBy("createdAt", "desc"), limit(30));
    const snapshot = await getDocs(q); renderThreads(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
  } catch (error) { list.innerHTML = `<p class="empty-state">${firebaseMessage(error)}</p>`; }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentUser) { showToast("スレッド作成にはログインが必要です。"); location.href = "./login.html"; return; }
  if (currentUserPostingRestricted) { showToast("このアカウントは現在投稿制限中です。"); return; }
  const data = new FormData(form); const title = data.get("title").trim(); const firstPost = data.get("body").trim(); const isPrivate = privateToggle.checked; const privatePassword = String(data.get("privatePassword") || "");
  const imageFiles = [...$("#thread-image").files];
  const inputAuthorName = data.get("authorName")?.trim() || "";
  if (!isAdminUser(currentUser) && inputAuthorName.includes("👑")) { showToast("王冠の絵文字は管理者専用です。"); return; }
  const author = postAuthor(currentUser, inputAuthorName, data.get("authorColor"));
  if (!title || (!firstPost && !imageFiles.length)) { showToast("本文または画像を入力してください。"); return; }
  if (isPrivate && privatePassword.length < 4) { showToast("プライベートスレッドのパスワードは4文字以上で入力してください。"); return; }
  const imageError = validateImages(imageFiles);
  if (imageError) { showToast(imageError); return; }
  try { if (!await canCreatePost(currentUser)) return; } catch (error) { showToast(firebaseMessage(error)); return; }
  createButton.disabled = true;
  let images = [];
  try {
    images = await uploadPostImages(imageFiles, currentUser.uid);
    const authorProfileVisible = isAdminUser(currentUser) || Boolean(inputAuthorName && inputAuthorName !== "名無しさん");
    const authorIsSubAdmin = (await getDoc(doc(db, "profiles", currentUser.uid))).data()?.isSubAdmin === true;
    // 通常スレッドにはプライベート用の項目を保存しない。既存のFirestoreルールでも
    // 従来どおり投稿でき、プライベート指定時だけ追加項目を使う。
    const threadData = { title, titleLower: title.toLocaleLowerCase("ja-JP"), firstPost, authorId: currentUser.uid, authorName: author.name, authorColor: author.color, authorProfileVisible, authorIsSubAdmin, imageUrls: images.map((image) => image.url), imagePaths: images.map((image) => image.path), imageUrl: images[0]?.url || null, createdAt: serverTimestamp(), replyCount: 0 };
    if (isPrivate) Object.assign(threadData, { isPrivate: true, privatePasswordHash: await passwordHash(privatePassword), privateReleased: false });
    const createdThread = await addDoc(collection(db, "threads"), threadData);
    // 画面遷移の前に送信を開始・完了させ、ブラウザによる通信中断を避ける。
    if (!isPrivate) await requestPostNotification({ type: "thread", threadId: createdThread.id });
    form.reset(); privatePasswordInput.disabled = true; privatePasswordInput.required = false; location.href = `./thread.html?id=${encodeURIComponent(createdThread.id)}`;
  } catch (error) {
    await removePostImages(images).catch(console.warn);
    console.error("Thread creation failed", error);
    const technicalReason = error?.code || error?.message;
    showToast(technicalReason ? `スレッドを作成できませんでした（${technicalReason}）` : firebaseMessage(error));
    createButton.disabled = false;
  }
});
$("#search-form").addEventListener("submit", (event) => { event.preventDefault(); const keyword = $("#search-input").value; $("#clear-search").hidden = !keyword.trim(); loadThreads(keyword); });
$("#clear-search").addEventListener("click", () => { $("#search-input").value = ""; $("#clear-search").hidden = true; loadThreads(); });
if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js?v=20260831-1").catch(console.warn));
