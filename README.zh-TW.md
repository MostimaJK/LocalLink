# LocalLink

[English](README.md) · **繁體中文**

在同一個區域網路內，讓 Windows 與 Mac 互傳檔案、資料夾和文字。每台裝置都有獨立的對話與傳輸記錄。

[下載最新版](https://github.com/MostimaJK/LocalLink/releases/latest) · [1.2.2 發行說明](docs/RELEASE-NOTES-1.2.2.md)

![英文版接收檔案清單，提供開啟檔案與所在資料夾的操作](docs/screenshots/received-en.png)

## 下載

請從 [GitHub 發行頁](https://github.com/MostimaJK/LocalLink/releases) 選擇套件。Windows 可選 Setup 安裝版或 Portable 免安裝版。Apple Silicon Mac 請選 arm64.dmg，Intel Mac 請選 x64.dmg，開啟後將 LocalLink 拖入「應用程式」。

SHA256SUMS.txt 列出四個套件的校驗值。Windows 版本尚未簽章，Mac 版本採臨時簽章，尚未經 Apple 公證。

Windows 安裝版可在「設定 → 關於 → 檢查更新」選擇「下載、安裝並重新啟動」。請先完成傳輸；若安裝中斷，可回到「關於」查看結果並重試已校驗的安裝包。

## 快速開始

1. 將兩台電腦連上同一個區域網路，分別啟動 LocalLink。
2. 選取附近的裝置，將檔案拖入對話，確認後傳送。傳送資料夾時會保留目錄結構。
3. 若要共享剪貼簿，請先配對，再於兩端的裝置詳情中選取對方。每次只與一台受信任的裝置共享。

## 日常工作流程

- **找檔並傳送**：點選對話中的放大鏡搜尋本機檔案或資料夾。Windows x64 可使用現有的 Everything 索引或隨附的引擎。
- **找回複製過的內容**：在「設定 → 剪貼簿」開啟本機歷史，以自訂快捷鍵搜尋文字與圖片縮圖。裝置間共享可獨立啟用。
- **讓 AI 處理收件**：從「設定 → MCP」複製設定至本機 stdio 用戶端，即可讀取已授權的項目或請求傳送檔案。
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

桌面傳輸已解除檔案與資料夾項目數量上限，預設超過 10 GB 的批次須手動確認，門檻可在設定中調整。桌面版直接傳送資料夾內的檔案並還原相對路徑，略過空資料夾；請更新兩端以支援目錄直傳。未完成的單檔重試時從頭傳送，預設協定尚無斷點續傳，通話仍在舊協定。已驗證 600 MiB 本機傳輸，未做 50 GB 或完整跨平台實機驗收。本次提供 Windows x64 與兩種 Mac 架構的桌面程式。

基於 Orbit 開發，靈感來自 LocalSend，無官方關聯。保留 [MIT 授權](LICENSE) 與 [第三方聲明](desktop/THIRD-PARTY-NOTICES.txt)。
