// Public profile page with a private-to-owner editable bio and combined post history.
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { collection, collectionGroup, doc, getDoc, getDocs, query, serverTimestamp, setDoc, where } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { $, firebaseMessage, formatDate, showToast } from "./util.js";
import { initTheme } from "./theme.js?v=20260831-2";
import { initAccountMenu } from "./account-menu.js?v=20260902-2";
import { initReportInbox } from "./reports.js?v=20260901-2";
import { syncPublicProfile } from "./user.js?v=20260902-1";
import { removeProfileImage, uploadProfileImage, validateImage } from "./media.js";

initTheme();
initAccountMenu();
initReportInbox();
const profileId = new URLSearchParams(location.search).get("uid");
const PRIMARY_ADMIN_UID = "ANIOWlijbUYy7mDaiRKW3DMlAX42";
const postList = $("#profile-post-list");
// 投稿欄と同じ役職アイコンを、名前の直後・編集ボタンの手前に配置します。
const profileRoleBadge = document.createElement("img");
profileRoleBadge.className = "author-role-badge profile-role-badge";
profileRoleBadge.hidden = true;
$("#profile-name").after(profileRoleBadge);
let currentUser = null;
let loadedProfile = null;

// The profile page has the same header controls as the board and thread pages.
void import("./notifications-mobile.js?v=20260901-1")
  .then(({ initNotifications }) => initNotifications(() => currentUser))
  .catch((error) => console.warn("Notification UI is unavailable.", error));

function safeImageURL(value) { return /^https:\/\//i.test(String(value || "")) ? String(value) : ""; }
// Keep a profile name on one line by reducing its size to the available space.
// The CSS ellipsis remains as a final guard for exceptionally long names.
function fitProfileName() {
  const nameElement = $("#profile-name");
  if (!nameElement) return;
  let size = Math.min(innerWidth <= 560 ? 24 : 32, Math.max(18, innerWidth * 0.06));
  const applySize = () => {
    nameElement.style.fontSize = `${size}px`;
    // 名前が縮小される場合も、アイコンの縦横を同じピクセル数に保つ。
    profileRoleBadge.style.width = `${size}px`;
    profileRoleBadge.style.height = `${size}px`;
  };
  applySize();
  while (nameElement.scrollWidth > nameElement.clientWidth && size > 13) {
    size -= 0.5;
    applySize();
  }
}
function renderProfile(profile) {
  const name = profile?.displayName || "ユーザー";
  const photoURL = safeImageURL(profile?.photoURL);
  $("#profile-name").textContent = name;
  const isPrimaryAdmin = profileId === PRIMARY_ADMIN_UID;
  const isSubAdmin = !isPrimaryAdmin && profile?.isSubAdmin === true;
  profileRoleBadge.hidden = !(isPrimaryAdmin || isSubAdmin);
  if (!profileRoleBadge.hidden) {
    profileRoleBadge.src = isPrimaryAdmin ? "./assets/admin-badge.png" : "./assets/subadmin-badge.png";
    profileRoleBadge.alt = isPrimaryAdmin ? "管理者" : "サブ管理者";
    profileRoleBadge.title = profileRoleBadge.alt;
  }
  $("#profile-bio").textContent = profile?.bio || "自己紹介はまだありません。";
  $("#profile-avatar").hidden = !photoURL;
  $("#profile-avatar").src = photoURL || "";
  $("#profile-avatar-fallback").hidden = Boolean(photoURL);
  $("#profile-avatar-fallback").textContent = name.slice(0, 1).toUpperCase();
  document.title = `${name} のプロフィール | 10ちゃんねる`;
  requestAnimationFrame(fitProfileName);
}
function postNode(post) { const article = document.createElement("article"); article.className = "profile-post"; const link = document.createElement("a"); link.className = "profile-post-link"; link.href = `./thread.html?id=${encodeURIComponent(post.threadId)}`; const title = document.createElement("h3"); title.textContent = post.title; const body = document.createElement("p"); body.textContent = post.body || "画像付きの投稿"; const meta = document.createElement("p"); meta.className = "muted"; meta.textContent = `${post.kind}　${formatDate(post.createdAt)}`; link.append(title, body, meta); article.append(link); return article; }
async function loadPosts(uid) {
  postList.innerHTML = '<p class="empty-state">投稿を読み込み中…</p>';
  // Fetch the two collections independently. A temporary failure in one must not
  // hide the other type of post from the profile page.
  const [threadResult, replyResult] = await Promise.allSettled([
    getDocs(query(collection(db, "threads"), where("authorId", "==", uid))),
    getDocs(query(collectionGroup(db, "replies"), where("authorId", "==", uid)))
  ]);

  const threads = threadResult.status === "fulfilled" ? threadResult.value.docs : [];
  const replies = replyResult.status === "fulfilled" ? replyResult.value.docs : [];
  const posts = [
    ...threads.map((item) => ({ kind: "スレッド", threadId: item.id, title: item.data().title || "無題のスレッド", body: item.data().firstPost, createdAt: item.data().createdAt })),
    ...replies.map((item) => ({ kind: "レス", threadId: item.ref.parent.parent?.id || "", title: "スレッドのレス", body: item.data().body, createdAt: item.data().createdAt }))
  ].filter((post) => post.threadId).sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

  $("#profile-post-count").textContent = `${posts.length} 件`;
  postList.replaceChildren();
  if (posts.length) posts.forEach((post) => postList.append(postNode(post)));
  else postList.innerHTML = '<p class="empty-state">投稿はまだありません。</p>';

  const failed = [threadResult, replyResult].find((result) => result.status === "rejected");
  if (failed) {
    const notice = document.createElement("p");
    notice.className = "empty-state";
    notice.textContent = `一部の投稿を読み込めませんでした。${firebaseMessage(failed.reason)}`;
    postList.prepend(notice);
  }
}
async function loadProfile(uid) {
  const snapshot = await getDoc(doc(db, "profiles", uid));
  const profile = snapshot.data() || { displayName: currentUser?.displayName || "ユーザー", photoURL: currentUser?.photoURL || "", bio: "" };
  loadedProfile = profile;
  renderProfile(profile);
  const ownProfile = currentUser?.uid === uid;
  $("#edit-name-button").hidden = !ownProfile;
  $("#edit-bio-button").hidden = !ownProfile;
  $("#edit-avatar-button").hidden = !ownProfile;
  $("#profile-avatar-form").hidden = true;
  $("#profile-name-form").hidden = true;
  $("#profile-bio-form").hidden = true;
  if (ownProfile) {
    $("#profile-name-input").value = profile.displayName || "";
    $("#profile-bio-input").value = profile.bio || "";
  }
  if (profile.isBanned === true) {
    $("#profile-post-count").textContent = "";
    postList.innerHTML = '<p class="banned-profile-notice">このユーザーはBANされています</p>';
    return;
  }
  await loadPosts(uid);
}
function canEditOwnProfile() { return Boolean(currentUser && currentUser.uid === profileId); }
async function saveProfileFields(fields, statusElement, successMessage) {
  try {
    await setDoc(doc(db, "profiles", currentUser.uid), {
      displayName: fields.displayName ?? loadedProfile.displayName,
      photoURL: fields.photoURL ?? safeImageURL(loadedProfile?.photoURL || currentUser.photoURL),
      photoPath: fields.photoPath ?? loadedProfile?.photoPath ?? "",
      bio: fields.bio ?? loadedProfile.bio ?? "",
      updatedAt: serverTimestamp()
    }, { merge: true });
    loadedProfile = { ...loadedProfile, ...fields };
    renderProfile(loadedProfile);
    statusElement.textContent = "";
    showToast(successMessage);
    return true;
  } catch (error) { statusElement.textContent = firebaseMessage(error); return false; }
}
$("#edit-name-button").addEventListener("click", () => {
  if (!canEditOwnProfile()) return;
  $("#profile-name-form").hidden = false;
  $("#profile-name-input").focus();
});
$("#edit-avatar-button").addEventListener("click", () => {
  if (!canEditOwnProfile()) return;
  $("#profile-avatar-form").hidden = false;
  $("#profile-avatar-input").click();
});
$("#edit-bio-button").addEventListener("click", () => {
  if (!canEditOwnProfile()) return;
  $("#profile-bio-form").hidden = false;
  $("#profile-bio-input").focus();
});
$("#profile-name-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canEditOwnProfile()) return;
  const displayName = $("#profile-name-input").value.trim();
  const status = $("#profile-name-status");
  if (!displayName) { status.textContent = "ユーザー名を入力してください。"; return; }
  if (await saveProfileFields({ displayName: displayName.slice(0, 80) }, status, "ユーザー名を保存しました。")) $("#profile-name-form").hidden = true;
});
$("#profile-bio-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canEditOwnProfile()) return;
  const bio = $("#profile-bio-input").value.trim();
  if (await saveProfileFields({ bio }, $("#profile-bio-status"), "自己紹介を保存しました。")) $("#profile-bio-form").hidden = true;
});
$("#profile-avatar-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canEditOwnProfile()) return;
  const status = $("#profile-avatar-status"), file = $("#profile-avatar-input").files[0];
  if (!file) { status.textContent = "画像を選択してください。"; return; }
  const error = validateImage(file);
  if (error) { status.textContent = error; return; }
  const submit = $("#profile-avatar-form button[type=submit]"); submit.disabled = true;
  let uploaded = null;
  try {
    uploaded = await uploadProfileImage(file, currentUser.uid);
    const oldPath = loadedProfile?.photoPath;
    if (await saveProfileFields({ photoURL: uploaded.url, photoPath: uploaded.path }, status, "プロフィール画像を保存しました。")) {
      if (oldPath && oldPath !== uploaded.path) await removeProfileImage(oldPath).catch(console.warn);
      $("#profile-avatar-form").reset(); $("#profile-avatar-form").hidden = true;
    } else await removeProfileImage(uploaded.path).catch(console.warn);
  } catch (uploadError) { if (uploaded) await removeProfileImage(uploaded.path).catch(console.warn); status.textContent = firebaseMessage(uploadError); }
  finally { submit.disabled = false; }
});
onAuthStateChanged(auth, async (user) => { currentUser = user; if (!user) { location.replace("./login.html"); return; } if (!profileId) { location.replace(`./profile.html?uid=${encodeURIComponent(user.uid)}`); return; } try { await syncPublicProfile(user); await loadProfile(profileId); } catch (error) { $("#profile-name").textContent = firebaseMessage(error); } });
addEventListener("resize", fitProfileName);
