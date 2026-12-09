// tools/field-mode-hash.mjs —— 產生場域模式密碼的雜湊（貼進 src/grooveMode/fieldMode.js 的 SALT、HASH）
//
// 用法：在終端機執行 `node tools/field-mode-hash.mjs`，照提示輸入密碼（不會顯示在畫面上）。
// 密碼本身不要寫進 repo、commit 訊息或對話；只有印出來的 SALT、HASH 可以公開。
// ⚠ ITERATIONS 必須跟 fieldMode.js 的 FIELD_MODE_TUNING.ITERATIONS 一樣。

import { pbkdf2Sync, randomBytes } from "node:crypto";

const ITERATIONS = 200000;

/** 讀一行密碼，不回顯 */
function askHidden(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return reject(new Error("請直接在終端機執行（需要可以輸入的視窗）"));
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let s = "";
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          return resolve(s);
        }
        if (ch === "\u0003") {
          stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") s = s.slice(0, -1);
        else s += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const pw = await askHidden("場域模式密碼：");
if (!pw) {
  console.error("密碼不能是空的");
  process.exit(1);
}
const again = await askHidden("再輸入一次：");
if (pw !== again) {
  console.error("兩次輸入不一樣");
  process.exit(1);
}

const salt = randomBytes(16).toString("hex");
const hash = pbkdf2Sync(pw, Buffer.from(salt, "hex"), ITERATIONS, 32, "sha256").toString("hex");
console.log("\n把這兩行貼進 src/grooveMode/fieldMode.js 的 FIELD_MODE_TUNING：\n");
console.log(`  SALT: "${salt}",`);
console.log(`  HASH: "${hash}",`);
