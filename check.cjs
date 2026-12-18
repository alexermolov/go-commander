const fs = require("fs");
const s = fs.readFileSync("frontend/src/App.tsx", "utf8");
let depth = 0, par = 0, bra = 0;
const st = [];
let line = 1;
let inStr = null;
let inTmpl = false;
let inLine = false;
let inBlock = false;
for (let i = 0; i < s.length; i++) {
  const c = s[i], n = s[i + 1];
  if (c === "\n") { line++; inLine = false; continue; }
  if (inLine) continue;
  if (inBlock) { if (c === "*" && n === "/") { inBlock = false; i++; } continue; }
  if (inStr) { if (c === "\\") { i++; continue; } if (c === inStr) inStr = null; continue; }
  if (inTmpl) { if (c === "\\") { i++; continue; } if (c === "`") inTmpl = false; continue; }
  if (c === "/" && n === "/") { inLine = true; i++; continue; }
  if (c === "/" && n === "*") { inBlock = true; i++; continue; }
  if (c === '"' || c === "'") { inStr = c; continue; }
  if (c === "`") { inTmpl = true; continue; }
  if (c === "{") { depth++; st.push([line, "{"]); }
  else if (c === "}") { depth--; st.pop(); }
  else if (c === "(") par++;
  else if (c === ")") par--;
  else if (c === "[") bra++;
  else if (c === "]") bra--;
}
console.log("braces", depth, "parens", par, "brackets", bra);
console.log("lastOpen", st.slice(-5));
