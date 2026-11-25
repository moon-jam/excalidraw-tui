# excalidraw-tui

[English](README.md) | 繁體中文

在 [kitty](https://sw.kovidgoyal.net/kitty/) 終端機裡用真正的 Excalidraw 編輯器畫圖，工具和快捷鍵都和 excalidraw.com 一樣。Excalidraw 直接在 excalidraw-tui 自己的 Node 行程裡執行，不需要瀏覽器，資料不會離開你的電腦。

excalidraw-tui 與 Excalidraw 沒有關係，也沒有得到 Excalidraw 的認可。

![終端機、CLI 和編輯器之間的關係](docs/diagrams/architecture.png)

## 為什麼

你可以打開 excalidraw.com、在 localhost 跑一份，或用 [Carbonyl](https://github.com/fathyb/carbonyl) 這類終端機瀏覽器湊合著看。但在終端機裡、不開任何瀏覽器，直接用真正的 Excalidraw，很酷，而且很快。拖曳時每秒最多送給 kitty 約 115 張畫面，大約一秒就能開好。

## 需求

- kitty，或其他支援 kitty graphics protocol 和 kitty keyboard protocol 的終端機
- Node.js 24 以上

## 安裝

```bash
npm install -g github:moon-jam/excalidraw-tui
excalidraw-tui drawing.excalidraw
```

npm 安裝時會順便 build 好 CLI。畫圖用的是 `@napi-rs/canvas` 套件，npm 會安裝它為你的平台預先編譯好的執行檔（macOS 約 30 MB，Linux 約 37 MB）。要開發 excalidraw-tui 本身的話，先 clone repo 再執行 `npm ci`，它會照 `package-lock.json` 安裝完全相同的版本並 build，之後用 `node dist/cli.js drawing.excalidraw` 執行。

excalidraw-tui 也能在 [Bun](https://bun.sh) 上執行：在 clone 下來的 repo 裡用 `bun dist/cli.js drawing.excalidraw`，測試過的是 Bun 1.4.4。速度和在 Node 上一樣：在模擬 retina 螢幕上 kitty 回應的偽終端機裡，拖曳時每次移動到畫面更新的時間，Node 26 和 Bun 都是 6.8 毫秒（120 次移動的中位數，跑三次），第一張畫面都在 1.0 到 1.3 秒之間出現，拖曳時 Bun 大約用掉一個 CPU 核心的 80%，Node 大約 115%。

## 使用方式

Ctrl+S（或 Cmd+S）存檔，檔案不存在時，第一次存檔會建立它。Ctrl+Q 離開，有未存的改動時要按兩次。其他操作都和 excalidraw.com 一樣，兩邊也能互相複製貼上。按 `?` 可以看所有快捷鍵。

| 選項        | 意思                                                           |
| ----------- | -------------------------------------------------------------- |
| `--scale N` | 每個 CSS 像素對應幾個終端機像素。retina 螢幕預設 2，其他預設 1 |

不開編輯器，直接把圖匯出成 PNG。匯出用的是 Excalidraw 自己的匯出功能，每次寫出的檔案都一模一樣：

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## 限制與已知問題

還沒有、之後可能會做：

- 插入或貼上圖片。繪圖裡原本的圖片會正常顯示。
- 素材庫、指令面板和搜尋。
- 主選單。在那之前，主題會跟著終端機的背景色，繪圖的背景色也沒辦法改。
- 「更多工具」選單。
- 把貼上的 Mermaid 語法轉成圖形，目前會變成文字。Excalidraw 要在瀏覽器裡排版圖表，jsdom 做不到，所以需要另外的轉換步驟。在那之前，可以先在 excalidraw.com 的「更多工具」選單用 Mermaid to Excalidraw 轉換，再把圖形貼到這裡。

大概不會做：

- 觸控板的雙指縮放：macOS 不會把雙指縮放的手勢傳給終端機裡的程式。請用 Ctrl 加滾輪，或縮放按鈕來縮放。
- 嵌入網頁、即時協作和文字轉圖表：它們需要瀏覽器或網路，而 excalidraw-tui 兩者都不用。

已知問題：

- 開著注音等輸入法時，輸入法也會拿走你為了切換工具或用快捷鍵而按的鍵，kitty 只會把這些鍵的放開送給 excalidraw-tui；excalidraw-tui 會依放開的鍵動作，所以工具和快捷鍵照樣能用。那個鍵可能還留在輸入法的組字裡，kitty 會把它顯示在游標的位置，直到你用 Escape 或 Backspace 清掉：輸入法在系統裡執行，excalidraw-tui 碰不到它。

## 安全性

.excalidraw 檔是資料，excalidraw-tui 也把別人給的檔案當資料處理：

- 繪圖裡的任何內容都不會被當成程式執行。jsdom 裡只執行 Excalidraw 本身的程式碼，不執行任何來自頁面的程式碼：`<script>` 標籤、`onerror` 這類行內事件處理器和 `javascript:` 連結都不會執行。Excalidraw 把繪圖裡的文字當成文字保存，excalidraw-tui 也不會啟動其他程式。
- 不會有資料離開這台電腦。jsdom 不載入任何網址，excalidraw-tui 也封鎖了它剩下的網路 API。嵌入的網頁不會載入，連結也不會開啟。
- 圖片只來自繪圖本身。圖片如果寫的是檔案路徑或網址，而不是內嵌的資料，就只顯示佔位圖，所以繪圖沒辦法把你磁碟上的圖片讀進匯出的檔案。
- 繪圖裡的文字或檔名沒辦法對終端機送出跳脫序列：狀態列和錯誤訊息會把控制字元印成 `\x1b` 之類的文字。
- 給 kitty 的畫面寫在只有你能進入的暫存目錄裡；存檔時先在繪圖旁邊寫一個新檔再取代原檔，如果那個檔名已經被放了符號連結，就拒絕寫入。

非常大或巢狀很深的繪圖仍然可能讓 excalidraw-tui 變慢或用光記憶體，在瀏覽器裡也一樣。

## 運作方式

excalidraw-tui 一開始是在 headless Chrome 裡執行 Excalidraw，再顯示它的截圖。要拿到真正的編輯器和一模一樣的畫面，這是最快的方法。但這需要先裝好 Chrome，而且每一張畫面都要截一張全尺寸的圖，在 Retina 螢幕上很慢。現在改成在 jsdom 裡執行同一份 Excalidraw bundle，用 Chrome 也在用的繪圖函式庫 Skia 來畫，所以不用另外安裝東西，畫面直接從 canvas 取得，每張畫面也只把改變的部分送給 kitty。

[docs/architecture.md](docs/architecture.md) 從按下一個鍵開始，一路說明它經過終端機、CLI 和在 jsdom 視窗裡執行的 Excalidraw，再變成一張畫面回來的過程。[docs/parity.md](docs/parity.md) 記錄了 excalidraw-tui 不再使用瀏覽器之前，和 Chrome 逐像素比較的結果。

## 參與開發

[CONTRIBUTING.md](CONTRIBUTING.md) 說明分支、commit 訊息、PR 和檢查的規則。開 PR 前先執行 `scripts/check.sh main`，它跑的檢查和 CI 相同。

`README.md` 和 `README.zh-TW.md` 是同一份內容的英文和繁體中文版本。改其中一份時，要在同一個 PR 一起改另一份；只改一份的話，`scripts/check.sh` 會失敗。如果你不會中文，可以用 AI 翻譯寫中文版，並在 PR 裡註明；reviewer 會檢查。

Coding agent 會讀 `.claude/skills/` 裡的 skill：`excalidraw-tui-conventions` 是 repo 規則，`excalidraw-tui-contribute` 用來開 PR，`excalidraw-tui-review` 用來做 review。

## 授權

excalidraw-tui 採用 [MIT 授權](LICENSE)。它打包了 Excalidraw（MIT，Copyright (c) 2020 Excalidraw）和 Excalidraw 用到的套件，並附上 Excalidraw 的字型：Excalifont、Virgil、Xiaolai、Assistant、Cascadia Code、Lilita One 和 Nunito 採用 SIL Open Font License 1.1，Comic Shanns 採用 MIT 授權，Liberation Sans 1.05 採用 Red Hat 附字型例外條款的 GPL v2 授權。build 時會把每一項的授權和版權聲明寫進 `dist/THIRD_PARTY_LICENSES`，內容取自各套件的授權檔和字型檔本身，上游的授權全文放在 `licenses/`。excalidraw-tui 與 Excalidraw 沒有關係，也沒有得到 Excalidraw 的認可。
