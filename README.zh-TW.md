# excalidraw-tui

[English](README.md) | 繁體中文

在 [kitty](https://sw.kovidgoyal.net/kitty/) 終端機裡用真正的 Excalidraw 編輯器畫圖，工具和快捷鍵都和 excalidraw.com 一樣。Excalidraw 直接在 excalidraw-tui 自己的 Node 行程裡執行，不需要瀏覽器，資料不會離開你的電腦。

excalidraw-tui 與 Excalidraw 沒有關係，也沒有得到 Excalidraw 的認可。

![終端機、CLI 和編輯器之間的關係](docs/diagrams/architecture.png)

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

檔案不存在時，第一次存檔會建立它。Ctrl+S（或 Cmd+S）存檔，Ctrl+Q 離開；有未存的改動時要按兩次 Ctrl+Q。其他按鍵和滑鼠操作都會送給 Excalidraw，所以它原本的快捷鍵都能用：`r` 矩形、`t` 文字、`a` 箭頭、`l` 線段，雙擊方塊可以在裡面打字。

- Excalidraw 的介面會像在 excalidraw.com 上一樣畫在終端機裡：標著各工具字母快捷鍵的工具列（`V` 選取、`R` 矩形、`D` 菱形、`O` 橢圓、`A` 箭頭、`L` 線段、`P` 手繪、`T` 文字、`E` 橡皮擦、`H` 手形，以及鎖定工具）、選取的圖形或目前工具的屬性面板（包括顏色、箭頭和字型的選擇器）、縮放和復原按鈕、按右鍵開啟的選單，以及按 `?` 開啟、列出所有快捷鍵的說明。
- 文字：任何語言都能打。用輸入法打的中文、日文和韓文會像在瀏覽器裡一樣輸入，Excalidraw 的手寫字型會用它的 Xiaolai 字型寫出來，和 excalidraw.com 一樣。貼上的文字會進入正在編輯的文字，或變成一個新的文字元素。
- 右鍵選單的「複製」也會把圖形放到系統剪貼簿，可以貼到 excalidraw.com；在 excalidraw.com 複製的圖形也能貼到這裡。
  | 選項        | 意思                                                           |
  | ----------- | -------------------------------------------------------------- |
  | `--scale N` | 每個 CSS 像素對應幾個終端機像素。retina 螢幕預設 2，其他預設 1 |

不開編輯器，直接把圖匯出成 PNG。匯出用的是 Excalidraw 自己的匯出功能，每次寫出的檔案都一模一樣：

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## 限制與已知問題

- 不提供：主選單、素材庫、插入圖片和「更多工具」選單，因為它們需要對話框或檔案。少了主選單，主題會跟著終端機的背景色，繪圖的背景色也沒辦法改。
- 觸控板的雙指縮放沒有作用：macOS 不會把雙指縮放的手勢傳給終端機裡的程式，所以 kitty 沒有東西可以送。請用 Ctrl 加滾輪，或縮放按鈕來縮放。
- 開著注音等輸入法時，輸入法也會拿走你為了切換工具或用快捷鍵而按的鍵，kitty 只會把這些鍵的放開送給 excalidraw-tui；excalidraw-tui 會依放開的鍵動作，所以工具和快捷鍵照樣能用。那個鍵可能還留在輸入法的組字裡，kitty 會把它顯示在游標的位置，直到你用 Escape 或 Backspace 清掉：輸入法在系統裡執行，excalidraw-tui 碰不到它。

## 開啟別人給的繪圖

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
