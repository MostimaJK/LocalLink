# LocalLink

[1.7.0 桌面候選版](docs/RELEASE-NOTES-1.7.0.md) 新增選擇性資料夾同步。以下下載連結仍指向已發布版本。

[English](README.md) · **繁體中文**

在同一個區域網路內，讓 Windows 與 Mac 互傳檔案、資料夾和文字。每台裝置都有獨立的對話與傳輸記錄。

[手機端預覽](mobile/locallink/README.md) · 使用手機瀏覽器掃描電腦上的 QR 碼即可配對，不必安裝 App。

已發行版本 · **[LocalLink 1.6.1](https://github.com/MostimaJK/LocalLink/releases/tag/v1.6.1)** · [下載](#下載) · [技術說明](docs/RELEASE-NOTES-1.6.1.md)

![我的收藏與分類統計](docs/screenshots/favorites-160-zh-Hant.png)

## 下載

| 平台 | 下載 | 大小 |
| --- | --- | ---: |
| Windows x64 | [安裝版](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-Setup-1.6.1.exe) | 110.2 MiB |
| Windows x64 | [免安裝版](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-1.6.1-Portable.exe) | 109.9 MiB |
| macOS · Apple silicon | [ARM64](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-1.6.1-arm64.dmg) | 126.2 MiB |
| macOS · Intel | [x64](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-1.6.1-x64.dmg) | 132.7 MiB |

[SHA-256](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/SHA256SUMS.txt) · Windows 版本尚未簽章。兩款 Mac 版本均採臨時簽章，尚未經 Apple 公證。開啟 DMG 後，將 LocalLink 拖入「應用程式」即可。

## 1.6.1 更新重點

- 點一下對話或「我的收藏」的空白處，即可輸入或貼上內容。修正從裝置切回收藏後，貼上截圖會跳回裝置對話的問題。
- 儲存後自動捲到最新收藏。可直接複製文字或圖片，在列表中展開筆記，較長的文章則另開閱讀視窗。
- 預覽圖片時，將游標移到想看的細節，滾動滾輪縮放，拖曳移動，按兩下還原。切換對話時也減少了縮圖閃爍。

### 我的收藏

- **我的收藏**。在對話中按右鍵儲存副本，或直接貼上文字、截圖和檔案。可依日期、類型或標籤查找，並將多筆收藏轉發至其他裝置。
- **搜尋與統計**。按 Ctrl+F 搜尋收藏，透過日曆跳至指定日期。統計面板可查看儲存空間、內容分布與整理建議。Windows 可選用系統 OCR 辨識圖片文字。
- **備份與遷移**。收藏保存在本機，可自訂位置及備份排程。BAT 預覽版使用獨立資料夾，請先完整備份，再於正式版中選擇「合併匯入」。
- **Agent 權限**。新安裝預設啟用 MCP 及收藏搜尋、正文讀取、新增文字與標籤建議。外部用戶端可能將內容傳送至其服務，連接前請檢查收藏設定。

### 共享資料夾與通知

- **共享資料夾**。兩台電腦都安裝最新版後，在已配對的裝置上按右鍵，選擇「設定共享資料夾」。可輸入路徑或選擇本機資料夾，對方接受邀請時自行選擇位置。
- **雙向同步**。首次同步前可用列表或樹狀檢視核對檔案大小、修改時間和方向。支援背景執行及一次同步多個項目。
- **同步信任**。雙方可分別授權單一資料夾，或點擊盾牌信任現有及日後確認關聯的資料夾。只對可信裝置開啟。獨立的唯讀共享可透過 [CLI 或 MCP](docs/preview-1.4.0.md#跨设备取文件) 存取。
- **通知中心**。查看未讀通知、待處理邀請、檔案衝突與傳輸結果。改善繁體中文、簡體中文和英文介面。

定時檢查只比對差異。同步時略過衝突與刪除，覆寫前的備份暫不自動清理。重要檔案請另外備份。

### 傳輸功能

- **傳輸與校驗。** 可暫停及續傳相容的傳輸批次。支援新版 Rust 模組的 Windows x64 裝置間使用 BLAKE3，其他桌面傳輸沿用 SHA-256。
- **離線佇列。** 拖曳排列收藏裝置。選取離線裝置並加入檔案，上線後會自動開始傳送。可在傳輸中心管理佇列。
- **快速分享。** 在檔案上按右鍵即可轉傳、複製路徑，或建立可限制時間與下載次數的區域網路連結。

Windows 安裝版可在「設定 → 關於 → 檢查更新」選擇「下載、安裝並重新啟動」。請先完成傳輸；若安裝中斷，可回到「關於」查看結果並重試已校驗的安裝包。

## 快速開始

1. 將兩台電腦連上同一個區域網路，分別啟動 LocalLink。
2. 選取附近的裝置，將檔案拖入對話，確認後傳送。傳送資料夾時會保留目錄結構。
3. 若要共享剪貼簿，請先配對，再於兩端的裝置詳情中選取對方。每次只與一台受信任的裝置共享。

## 日常工作流程

- **找檔並傳送**：點選對話中的放大鏡搜尋本機檔案或資料夾。Windows x64 可使用現有的 Everything 索引或隨附的引擎。
- **找回複製過的內容**：在「設定 → 剪貼簿」開啟本機歷史，以自訂快捷鍵搜尋文字與圖片縮圖。裝置間共享可獨立啟用。
- **讓 AI 處理收件**：從「設定 → AI 存取」複製設定至本機 stdio 用戶端，即可讀取已授權的項目或請求傳送檔案。
- **連接手機與管理傳輸**：手機可掃描 QR 碼加入分享；桌面端可選擇傳輸路線、測速，並在接收清單中多選檔案。

![英文版剪貼簿設定，包含快捷鍵、偵測間隔與外觀選項](docs/screenshots/clipboard-settings-en.png)

## 執行原始碼

```powershell
git clone https://github.com/MostimaJK/LocalLink.git
cd LocalLink
npm --prefix desktop ci
npm start
```

Windows 亦可執行 Start-LocalLink.bat。

點選「與手機互傳」，用手機掃碼後輸入電腦上顯示的六位配對碼。預設最多八個瀏覽器可在 15 分鐘內掃同一個碼加入臨時群組。可在開始前取消多台手機共享。群組可傳送文字，檔案由電腦中轉，各接收者自行接受或拒絕。所有已配對的手機都能下載電腦選取的檔案，各手機的上傳請求分別確認。收起 QR 面板後仍可從標題列選擇檔案或管理共享。群組對話會顯示已分享的檔案與訊息。若要解除裝置信任，請在「裝置詳情」的信任狀態右側按「解除信任」。未配對的 QR 碼於 15 分鐘後失效；配對後可持續互傳，直到按「結束共享」或完全退出 LocalLink。最小化或隱藏到系統匣時仍可繼續傳輸。每次最多上傳 100 個檔案，合計 約 1.07 GB。

部署 HTTPS 時，在啟動前將 `LOCALLINK_SHARE_HOST` 設為手機可解析至所選區域網路位址的主機名稱，`LOCALLINK_SHARE_CERT` 設為 PEM 憑證鏈路徑，`LOCALLINK_SHARE_KEY` 設為 PEM 私鑰路徑。手機須信任簽發機構。設定有誤時無法啟動共享。尚未設定 TLS 時，每次使用未加密 HTTP 都需手動確認，僅適合在可信任的私人網路傳送非敏感檔案。

Windows x64 打包需要 Node.js 22 以上版本、穩定版 Rust（MSVC）、Visual Studio C++ 建置工具及 Windows SDK。將 Cargo 加入 PATH 後，依序執行 `npm --prefix desktop run build:native` 和 `npm --prefix desktop run test:native`。未安裝 Rust 時仍可用 Node 路徑預覽原始碼。

在 Windows 開發時可用 `npm start` 直接測試變更。`npm --prefix desktop run test:windows:preflight` 會檢查檔案處理、裝置探索復原及更新流程。需要安裝版與免安裝版時，執行 `npm --prefix desktop run build:win:both` 即可共用一次應用程式封裝，兩個成品位於 `desktop/dist/windows/`。

## macOS 開發預覽

在 Mac 上可使用上述原始碼啟動指令。Apple Silicon 使用 `npm run desktop:build:mac -- --arm64` 建立磁碟映像，Intel 使用 `npm run desktop:build:mac -- --x64`。

手動工作流程 **Build and test macOS candidates** 會分別建置兩種架構、掛載 DMG，並從封裝後的程式測試檔案收發。區域網路探索及 Mac 與 Windows 之間的互通仍待雙機驗證。

## 限制

桌面傳輸已解除檔案與資料夾項目數量上限，預設超過 10 GB 的批次須手動確認，門檻可在設定中調整。桌面版直接傳送資料夾內的檔案並還原相對路徑，略過空資料夾；請更新兩端以支援目錄直傳。相容的 HTTPS 裝置間可續傳至少 1 MiB 的檔案。1.4.0 已移除舊版通話協定。已在本機透過 HTTPS 驗證 1.2.3 與 1.2.5 雙向傳輸超過 10 GiB 的檔案，實際速度取決於網路和裝置。本次提供 Windows x64 與兩種 Mac 架構的桌面程式。

基於 Orbit 開發，靈感來自 LocalSend，無官方關聯。保留 [MIT 授權](LICENSE) 與 [第三方聲明](desktop/THIRD-PARTY-NOTICES.txt)。另見 [Rust 授權聲明](desktop/RUST-NOTICES.txt) 與 [Google Sans 授權](desktop/src/fonts/google-sans/OFL.txt)。
