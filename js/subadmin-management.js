// サブ管理者設定ページの共通UIと管理者専用の一覧を初期化します。
import { initTheme } from "./theme.js";
import { initAccountMenu } from "./account-menu.js?v=20260902-2";
import { initReportInbox } from "./reports.js?v=20260902-1";
import { initSubAdminPage } from "./subadmins.js?v=20260902-1";

initTheme();
initAccountMenu();
initReportInbox();
initSubAdminPage();
