// Files behind the file panes (v12). Fake repository contents for the prototype.
// get() is time-traveled: one path can hold several versions, each with the minute it
// appeared, so opening charts.html at 16:20 says "not yet" and at 16:31 shows the charts.
// Everything here is invented; nothing reads the real disk.
(function () {
  "use strict";

  const H = (h, m = 0) => h * 60 + m;
  const Y = (h, m = 0, d = 1) => H(h, m) - d * 1440;

  // ---------------------------------------------------------------- markdown
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // Link targets that cannot execute anything. Anything else stays plain text,
  // because md() also renders agent messages we did not write.
  const LINK_OK = /^(?:https?:\/\/|mailto:|\/|#|\.{0,2}\/)/i;
  const MARK = "\u0001";

  function inline(s) {
    let t = esc(s);
    const codes = [];
    t = t.replace(/`([^`]+)`/g, (m, c) => {
      codes.push(c);
      return MARK + (codes.length - 1) + MARK;
    });
    // one level of nested parens so [x](javascript:alert(1)) parses whole instead of leaving a ")",
    t = t.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (m, label, url) => {
      const probe = url.replace(/&amp;/g, "&");
      if (!LINK_OK.test(probe) || /^\s*javascript:/i.test(probe)) {
        return '<span class="lnk">' + label + "</span>";
      }
      return '<a href="' + url + '" target="_blank" rel="noopener">' + label + "</a>";
    });
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    t = t.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
    t = t.replace(new RegExp(MARK + "(\\d+)" + MARK, "g"), (m, i) => "<code>" + codes[+i] + "</code>");
    return t;
  }

  const RE_UL = /^\s{0,3}[-*+]\s+(.*)$/;
  const RE_OL = /^\s{0,3}(\d{1,3})[.)]\s+(.*)$/;
  const RE_H = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const RE_HR = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
  const RE_FENCE = /^\s{0,3}(?:```|~~~)/;
  const RE_QUOTE = /^\s{0,3}>\s?(.*)$/;

  function splitRow(line) {
    let s = line.trim();
    if (s.charAt(0) === "|") s = s.slice(1);
    if (s.charAt(s.length - 1) === "|") s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
  }

  function isTableSep(line) {
    if (line.indexOf("|") < 0) return false;
    const cells = splitRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
  }

  function startsBlock(line) {
    return RE_H.test(line) || RE_UL.test(line) || RE_OL.test(line) ||
      RE_QUOTE.test(line) || RE_HR.test(line) || RE_FENCE.test(line);
  }

  // A wrapped line under a list item stays in that item; it is not a new paragraph.
  function isListCont(line) {
    return /^\s{2,}\S/.test(line) && !startsBlock(line.trim());
  }

  function md(src) {
    const lines = String(src == null ? "" : src).replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      if (RE_FENCE.test(line)) {
        const body = [];
        i++;
        while (i < lines.length && !RE_FENCE.test(lines[i])) body.push(lines[i++]);
        i++; // closing fence, or past the end when the fence was never closed
        out.push('<pre class="mdpre"><code>' + esc(body.join("\n")) + "</code></pre>");
        continue;
      }

      const h = line.match(RE_H);
      if (h) {
        const n = h[1].length;
        out.push("<h" + n + ">" + inline(h[2]) + "</h" + n + ">");
        i++;
        continue;
      }

      if (RE_HR.test(line)) { out.push("<hr>"); i++; continue; }

      if (RE_QUOTE.test(line)) {
        const body = [];
        while (i < lines.length && RE_QUOTE.test(lines[i])) body.push(RE_QUOTE.exec(lines[i++])[1]);
        out.push("<blockquote>" + md(body.join("\n")) + "</blockquote>");
        continue;
      }

      if (line.indexOf("|") >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf("|") >= 0) rows.push(splitRow(lines[i++]));
        const th = head.map((c) => "<th>" + inline(c) + "</th>").join("");
        const tr = rows.map((r) =>
          "<tr>" + head.map((_, k) => "<td>" + inline(r[k] == null ? "" : r[k]) + "</td>").join("") + "</tr>").join("");
        out.push('<div class="mdtw"><table><thead><tr>' + th + "</tr></thead><tbody>" + tr + "</tbody></table></div>");
        continue;
      }

      if (RE_UL.test(line)) {
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(RE_UL);
          if (m) { items.push(m[1]); i++; continue; }
          if (items.length && isListCont(lines[i])) {
            items[items.length - 1] += " " + lines[i++].trim();
            continue;
          }
          break;
        }
        out.push("<ul>" + items.map((t) => "<li>" + inline(t) + "</li>").join("") + "</ul>");
        continue;
      }

      if (RE_OL.test(line)) {
        const first = RE_OL.exec(line);
        const items = [first[2]];
        i++;
        while (i < lines.length) {
          const m = lines[i].match(RE_OL);
          if (m) { items.push(m[2]); i++; continue; }
          if (isListCont(lines[i])) {
            items[items.length - 1] += " " + lines[i++].trim();
            continue;
          }
          break;
        }
        out.push("<ol" + (+first[1] !== 1 ? ' start="' + +first[1] + '"' : "") + ">" +
          items.map((t) => "<li>" + inline(t) + "</li>").join("") + "</ol>");
        continue;
      }

      // paragraph: everything up to the next blank line or block starter
      const p = [];
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]) &&
        !(lines[i].indexOf("|") >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
        p.push(lines[i++]);
      }
      if (p.length) out.push("<p>" + inline(p.join("\n")) + "</p>");
      else i++; // a lone line that started a block we do not handle: skip it rather than loop
    }
    return out.join("\n");
  }

  function mdView(text, mode) {
    const src = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    if (mode !== "source") return '<div class="mdv">' + md(src) + "</div>";
    const lines = src.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop(); // no phantom last line
    // No newlines between spans: <pre> would turn each one into an extra blank row.
    return '<pre class="mdsrc">' +
      lines.map((l) => '<span class="ml">' + esc(l) + "</span>").join("") + "</pre>";
  }

  // srcdoc needs the five attribute-hostile characters escaped; CSS inside the doc is untouched.
  function escAttr(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/"/g, "&quot;")
      .replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function htmlView(text, title) {
    return '<iframe class="htmlv" sandbox="" title="' + escAttr(title == null ? "미리보기" : title) +
      '" srcdoc="' + escAttr(text) + '"></iframe>';
  }

  function kindOf(path) {
    const p = String(path || "").toLowerCase();
    if (/\.(md|markdown)$/.test(p)) return "md";
    if (/\.(html?|xhtml)$/.test(p)) return "html";
    if (/\.csv$/.test(p)) return "csv";
    return "text";
  }

  // ---------------------------------------------------------------- file lookup
  function get(tid, path, now) {
    const box = FILES[tid];
    if (!box || !box[path]) return null;
    const at = now == null ? Infinity : now;
    let best = null;
    for (const v of box[path]) {
      if (v.from <= at && (best === null || v.from > best.from)) best = v;
    }
    return best ? { path: path, kind: kindOf(path), text: best.text, from: best.from } : null;
  }

  function list(tid, now) {
    const box = FILES[tid];
    if (!box) return [];
    const at = now == null ? Infinity : now;
    return Object.keys(box).filter((p) => box[p].some((v) => v.from <= at));
  }

  // ---------------------------------------------------------------- standalone html pages
  // One stylesheet for every generated report page: the long report, charts.html and the two
  // figure sheets share the axis/gutter rhythm, so they look like one author drew them.
  const PAGE_CSS = [
    ":root{--ink:#18181b;--mute:#52525b;--faint:#71717a;--line:#a1a1aa;--soft:#e4e4e7;--block:#f4f4f5;--paper:#fff;--accent:#d92d32}",
    "*{box-sizing:border-box}",
    "body{margin:0;padding:24px 20px 40px;background:#fafafa;color:var(--ink);",
    "font:13.5px/1.6 system-ui,-apple-system,'Apple SD Gothic Neo','Segoe UI',Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%}",
    ".page{max-width:880px;margin:0 auto}",
    ".top{border-bottom:2px solid var(--ink);padding-bottom:10px;margin-bottom:18px}",
    ".top h1{font-size:19px;line-height:1.3;margin:0 0 4px}",
    ".top p{margin:0;color:var(--mute);font-size:11.5px}",
    "figure{margin:0 0 22px;background:var(--paper);border:1px solid var(--soft);border-radius:5px;padding:14px 16px 10px}",
    "figure h2{font-size:14px;margin:0 0 2px}",
    "figure .sub{margin:0 0 10px;color:var(--mute);font-size:11.5px}",
    "figure figcaption{margin-top:8px;padding-top:7px;border-top:1px dashed var(--soft);color:var(--faint);font-size:11px}",
    "svg{display:block;width:100%;height:auto}",
    "svg text{font-family:system-ui,-apple-system,'Apple SD Gothic Neo','Segoe UI',sans-serif}",
    "footer{margin-top:8px;padding-top:8px;border-top:1px solid var(--soft);color:var(--faint);font-size:11px}",
    ".doc{max-width:760px;padding:6px 0 20px;overflow-wrap:break-word}",
    ".doc h1{font-size:22px;line-height:1.3;margin:0 0 10px}",
    ".doc h2{font-size:16.5px;margin:26px 0 8px;padding-bottom:5px;border-bottom:1px solid var(--soft)}",
    ".doc h3{font-size:14px;margin:18px 0 6px}",
    ".doc p{margin:0 0 10px}",
    ".doc ul,.doc ol{margin:0 0 11px;padding-left:1.35em}",
    ".doc li{margin:3px 0}",
    ".doc blockquote{margin:12px 0;padding:7px 12px;border-left:3px solid var(--line);background:var(--block);color:var(--mute)}",
    ".doc blockquote p:last-child{margin:0}",
    ".doc code{font:12px ui-monospace,'SF Mono',Menlo,Consolas,monospace;background:var(--block);padding:0 3px;border-radius:2px}",
    ".doc .mdpre{margin:12px 0;padding:9px 11px;background:var(--block);border:1px solid var(--soft);border-radius:3px;overflow-x:auto}",
    ".doc .mdpre code{background:none;padding:0;font-size:11.5px;line-height:1.5;white-space:pre}",
    ".doc hr{border:0;border-top:1px solid var(--soft);margin:20px 0}",
    ".doc .mdtw{margin:12px 0;overflow-x:auto;border:1px solid var(--soft);border-radius:3px}",
    ".doc table{border-collapse:collapse;width:100%;font-size:12.5px;background:var(--paper)}",
    ".doc th,.doc td{border:1px solid var(--soft);padding:5px 8px;text-align:left;vertical-align:top}",
    ".doc th{background:var(--block);font-weight:650;white-space:nowrap}",
    ".doc .lnk{text-decoration:underline dotted}",
    "@media (max-width:560px){body{padding:14px 12px 30px}figure{padding:11px 11px 8px}}"
  ].join("\n");

  function page(title, sub, body, foot) {
    return [
      "<!doctype html>",
      '<html lang="ko">',
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      "<title>" + esc(title) + "</title>",
      "<style>",
      PAGE_CSS,
      "</style>",
      "</head>",
      "<body>",
      '<main class="page">',
      // A printed report carries its own title in the body; charts pages use this header.
      title ? '<header class="top"><h1>' + esc(title) + "</h1><p>" + esc(sub) + "</p></header>" : "",
      body,
      "<footer>" + esc(foot) + "</footer>",
      "</main>",
      "</body>",
      "</html>"
    ].join("\n");
  }

  // ---------------------------------------------------------------- T-203 robotics-structure.md, 15:20 (long)
  // Line arrays, not template literals: the report needs backticks, pipes and `#`, which
  // a template literal would fight. Paragraphs are soft-wrapped like a written page.
  const LONG_MD = [
    "# 로봇 산업 구조 조사",
    "",
    "> T-203 · 2026-11-28 · 자료 63건 (영상 9 · 발표·서한 14 · 특허 40) · 업체 18곳",
    ">",
    "> 공개 자료만 썼습니다. 사내 자료와 유료 리포트는 쓰지 않았습니다.",
    "",
    "## 들어가며",
    "",
    "이 글은 휴머노이드 로봇 산업을 네 층으로 나눠 읽습니다. 부품, 완성 로봇, 두뇌(모델·칩), 고객입니다.",
    "층을 나누는 이유는 돈이 어디로 가는지가 층마다 다르기 때문입니다. 부품은 대당 원가의 대부분을",
    "가져가고, 완성 로봇은 아직 파는 수가 적고, 두뇌는 로봇 회사 밖에서 오는 경우가 많고, 고객은",
    "아직 시험 단계입니다. 이 네 층을 한 장에 겹쳐 놓으면 “지금 무엇이 병목인가”가 눈에 보입니다.",
    "",
    "자료는 T-202 가 모은 63건을 썼습니다. 영상 9건은 자막을 뽑아 읽었고, 발표와 주주 서한 14건은",
    "본문을 그대로 인용했습니다. 특허는 214건 가운데 Optimus 와 손·관절 구동에 닿는 40건만 남겼고",
    "나머지 174건은 관련이 없어 버렸습니다. 버린 목록은 T-202 의 작업 폴더에 그대로 있습니다.",
    "",
    "숫자가 나오는 곳에는 출처를 붙였습니다. 출처가 없는 숫자는 제 계산입니다. 계산은 본문에 식을",
    "남겼으니 반박하실 때 같이 봐 주시면 좋겠습니다. 확인하지 못한 것은 “모른다”고 적었습니다.",
    "",
    "이 글은 투자 판단을 위한 글이 아닙니다. 산업의 모양을 한 번 그려 두고, 다음 조사에서 어디를 더",
    "파야 하는지 정하는 것이 목적입니다. 그래서 결론도 “사라·팔아라”가 아니라 “이 숫자를 지켜보자”입니다.",
    "",
    "---",
    "",
    "## 1장 시장 — 작지만 빠르게 커집니다",
    "",
    "### 1.1 지금의 크기",
    "",
    "2024년 휴머노이드 시장은 24억 달러였습니다. 출하는 3,100대 남짓이었고, 대당 평균 단가는 77만",
    "달러였습니다. 이 단가는 소비자 가격이 아니라 연구소와 공장이 시험용으로 사는 기체의 가격입니다.",
    "양산 가격이 아니라는 점을 먼저 못 박아 둡니다. 77만 달러짜리 로봇은 팔리는 물건이 아니라",
    "사는 사람이 정해져 있는 물건입니다.",
    "",
    "2026년, 즉 올해는 61억 달러로 봅니다. 출하 1만 2천 대, 평균 단가 51만 달러입니다. 2년 만에",
    "대수는 네 배 가까이 늘고 단가는 3분의 2로 내려갔습니다. 이 두 숫자가 같이 움직인다는 것이",
    "이 산업의 성격을 가장 잘 보여 줍니다. 많이 만들수록 싸지고, 싸질수록 많이 팔립니다.",
    "",
    "### 1.2 표 하나로",
    "",
    "표 1. 휴머노이드 시장 (2024–2030)",
    "",
    "| 연도 | 시장 규모 (억 달러) | 출하 (천 대) | 평균 단가 (만 달러) | 주 사용처 |",
    "|---|---|---|---|---|",
    "| 2024 | 24 | 3.1 | 77 | 연구소 · 공장 시험 |",
    "| 2026 | 61 | 12 | 51 | 자동차 · 물류 공장 시범 |",
    "| 2028 | 152 | 46 | 33 | 물류 · 제조 확산 |",
    "| 2030 | 380 | 180 | 21 | 가정 초기 |",
    "",
    "자료에서 뽑은 원자료는 이렇습니다. 표의 나머지 칸은 여기서 계산했습니다.",
    "",
    "```",
    "# 시장 규모, 억 달러",
    "2024 24",
    "2026 61",
    "2028 152",
    "2030 380",
    "```",
    "",
    "계산은 단순합니다. 연평균 성장률은 (380 / 24) ^ (1/6) − 1 로 연 58% 입니다. 같은 방식으로",
    "출하는 연 97%, 평균 단가는 연 −19% 입니다. 1.97 × 0.81 = 1.60 이므로 두 숫자를 곱하면 시장",
    "성장률 58% 가 다시 나옵니다. 표 안에서 셈이 맞는다는 것만 확인했고, 표 자체가 맞다는 뜻은",
    "아닙니다.",
    "",
    "### 1.3 이 표를 읽는 법",
    "",
    "16배 성장이라는 말이 먼저 눈에 들어옵니다. 그러나 16배는 6년치입니다. 한 해로 나누면 58% 이고,",
    "이 정도 성장률은 2010년대 산업용 협동로봇 시장에서도 나왔던 숫자입니다. 놀라운 것은 성장률이",
    "아니라 단가 하락과 대수 증가가 동시에 일어난다는 점입니다. 보통은 많이 팔리면 비싸지고,",
    "싸지면 덜 팔립니다. 여기서는 둘이 같은 방향으로 갑니다. 부품이 싸지기 때문입니다.",
    "",
    "주 사용처 칸도 같이 봐야 합니다. 2024년의 구매자는 연구소입니다. 연구소는 값을 깎지 않습니다.",
    "2028년의 구매자는 물류 창고이고, 창고는 값을 깎습니다. 2030년의 구매자는 가정이고, 가정은",
    "값뿐 아니라 소음과 안전까지 따집니다. 같은 380억 달러라도 누가 내는 돈인지가 완전히 다릅니다.",
    "",
    "> 2030년 숫자는 가정 위에 놓인 가정입니다. 출하 18만 대와 단가 21만 달러 중 하나만 틀려도",
    "> 380억 달러는 크게 흔들립니다. 이 글에서 가장 믿기 어려운 숫자입니다.",
    "",
    "### 1.4 누가 사는가",
    "",
    "자동차 공장이 첫 구매자입니다. 라인에서 반복되는 부품 운반과 검사가 휴머노이드에게 가장",
    "쉬운 일입니다. 공장은 바닥이 평평하고, 조명이 일정하고, 사람이 이미 안전 규칙을 지키도록",
    "훈련되어 있습니다. 로봇에게 유리한 환경을 사람이 이미 만들어 둔 셈입니다.",
    "",
    "물류 창고가 두 번째입니다. 공장보다 물건이 불규칙하고, 바닥이 넓고, 야간에도 돌아갑니다.",
    "야간 근무는 사람을 구하기 어렵고 임금이 비쌉니다. 로봇의 2~3시간 배터리로는 한 교대를 못",
    "채우지만, 창고는 충전 자리를 쉽게 만들 수 있습니다. 배터리 문제를 구조로 푸는 곳입니다.",
    "",
    "가정은 아직 시장이 아닙니다. 시험은 있습니다. 1X 가 가정에 기체를 넣고, Figure 와 Tesla 도",
    "집 안 시연을 공개했습니다. 그러나 가정은 안전 규칙도, 책임 소재도, 값을 낼 이유도 아직",
    "정리되지 않았습니다. 2030년의 18만 대 가운데 가정이 차지하는 몫은 이 글에서 10% 아래로",
    "잡았습니다.",
    "",
    "## 2장 업체 — 18곳, 세 덩어리",
    "",
    "완성 로봇 10곳, 부품 5곳, 두뇌 3곳을 골랐습니다. 고르는 기준은 “공개된 자료로 확인할 수 있는",
    "회사”입니다. 발표만 있고 시연 영상이 없는 회사, 특허만 있고 제품이 없는 회사는 뺐습니다.",
    "그래서 이 목록은 산업의 전부가 아니라, 확인 가능한 부분입니다.",
    "",
    "표 2. 업체 18곳 (공개 시연 수 × 손 자유도)",
    "",
    "| 업체 | 국가 | 층 | 제품 | 공개 시연 | 손 자유도 |",
    "|---|---|---|---|---|---|",
    "| Tesla | 미국 | 완성 로봇 | Optimus | 22 | 22 |",
    "| Figure | 미국 | 완성 로봇 | Figure 02 | 18 | 16 |",
    "| Agility Robotics | 미국 | 완성 로봇 | Digit | 30 | 4 |",
    "| 1X | 노르웨이 | 완성 로봇 | NEO Gamma | 9 | 10 |",
    "| Unitree | 중국 | 완성 로봇 | G1 | 26 | 6 |",
    "| UBTech | 중국 | 완성 로봇 | Walker S1 | 14 | 12 |",
    "| Boston Dynamics | 미국 | 완성 로봇 | Atlas (전동) | 8 | — |",
    "| Apptronik | 미국 | 완성 로봇 | Apollo | 11 | 8 |",
    "| Neura Robotics | 독일 | 완성 로봇 | 4NE-1 | 6 | 7 |",
    "| Agile Robots | 독일 | 완성 로봇 | Diana | 5 | 6 |",
    "| Harmonic Drive | 일본 | 부품 | 하모닉 감속기 | — | — |",
    "| Nabtesco | 일본 | 부품 | RV 감속기 | — | — |",
    "| Maxon | 스위스 | 부품 | 액추에이터 모터 | — | — |",
    "| ATI | 미국 | 부품 | 힘·촉각 센서 | — | — |",
    "| Samsung SDI | 한국 | 부품 | 배터리 셀 | — | — |",
    "| NVIDIA | 미국 | 두뇌 | GR00T · Jetson Thor | — | — |",
    "| Google DeepMind | 영국 | 두뇌 | Gemini Robotics | — | — |",
    "| Physical Intelligence | 미국 | 두뇌 | π0 | — | — |",
    "",
    "### 2.1 Tesla",
    "",
    "Tesla Optimus 는 공개 시연 22건, 손 자유도 22입니다. 18곳 가운데 손 자유도가 20을 넘는 곳은",
    "Tesla 하나입니다. 사람 손이 21~24 자유도이므로, 사람 손과 같은 자유도를 가진 손을 가진 회사가",
    "하나 있다고 볼 수 있습니다. 자유도가 많다고 잘 잡는 것은 아니지만, 자유도가 적으면 잡을 수",
    "있는 물건의 종류가 줄어듭니다.",
    "",
    "Tesla 를 이 표에 넣으면서 한 가지를 확인했습니다. 시연 22건 가운데 절반 이상이 무대 위",
    "시연입니다. 공장에서 8시간을 돌린 기록은 아직 공개되지 않았습니다. 무대 시연과 교대 근무는",
    "다른 일입니다. 이 구분은 표에 담기지 않아서 본문에 적어 둡니다.",
    "",
    "### 2.2 나머지 완성 로봇 9곳",
    "",
    "Agility 는 시연 30건으로 가장 많고 손 자유도는 4입니다. 모순이 아닙니다. Digit 은 창고에서",
    "상자를 옮기는 일을 합니다. 상자를 옮기는 데 손가락 열 개는 필요 없습니다. 빨래를 개는 일과",
    "상자를 옮기는 일은 같은 로봇이 하기 어렵고, Agility 는 앞의 일을 포기한 대신 뒤의 일을",
    "빨리 반복했습니다.",
    "",
    "Figure 는 18건에 16 자유도입니다. 손이 사람에 가깝고 시연도 고르게 있습니다. BMW 공장",
    "투입이 대표 사례이고, 자체 모델을 씁니다. 1X 는 9건에 10 자유도로 시연이 적은 편입니다.",
    "대신 가정 시험을 먼저 시작했습니다. 숫자가 낮은 것이 약해서가 아니라, 보여 주는 방식을",
    "달리 골랐기 때문입니다.",
    "",
    "Unitree 는 26건에 6 자유도입니다. 시연이 많은 이유는 연구용으로 많이 팔렸기 때문입니다.",
    "연구실이 사서 논문을 쓰면 그 영상이 시연으로 잡힙니다. UBTech 는 14건에 12 자유도로",
    "공장 라인 시험에 집중합니다. Boston Dynamics 는 8건이고 손 자유도는 공개하지 않았습니다.",
    "",
    "국가로 나누면 미국 8, 중국 2, 일본 2, 독일 2, 나머지 네 나라가 각 1곳입니다. 완성 로봇만",
    "보면 미국 5, 중국 2, 유럽 3입니다. 이 표본에서 미국이 두드러지는 것은 사실이지만, 표본이",
    "영어권 자료에 기울어 있다는 점은 감안해야 합니다. 중국 회사는 공개 영상이 적고, 그 영상이",
    "중국어 플랫폼에만 있는 경우가 많아 제가 놓쳤을 수 있습니다.",
    "",
    "### 2.3 시연 수를 센 이유",
    "",
    "매출이 공개된 회사가 거의 없습니다. 그래서 공개 시연 수를 “실제로 돌아간 적이 있는가”의",
    "대리 지표로 썼습니다. 대리 지표의 한계는 분명합니다. 시연 1건이 1분일 수도 있고 8시간일",
    "수도 있습니다. 이 표는 질이 아니라 양입니다.",
    "",
    "1. 공개 영상·발표에 등장한 서로 다른 시연 장면 수를 셉니다.",
    "2. 같은 장면을 여러 번 올린 것은 한 번으로 셉니다.",
    "3. 무대 시연과 현장 시연을 구분하지 않습니다. 위 Tesla 항목의 단서를 참고해 주세요.",
    "4. 손 자유도는 회사가 공개한 수치만 씁니다. 없으면 — 입니다.",
    "",
    "## 3장 공급망 — 네 층",
    "",
    "### 3.1 층",
    "",
    "- 부품: 감속기, 액추에이터, 센서, 배터리. 몸의 뼈와 근육과 감각입니다.",
    "- 완성 로봇: 부품을 사서 몸을 만들고 소프트웨어를 얹습니다.",
    "- 두뇌: 모델과 칩. 어디서 보고 어떻게 움직일지 정합니다.",
    "- 고객: 공장, 창고, 가정. 돈을 내는 사람입니다.",
    "",
    "### 3.2 어디로 흐르나",
    "",
    "물건은 왼쪽에서 오른쪽으로 흐릅니다. 부품사가 감속기와 모터를 완성 로봇 회사에 팔고, 완성",
    "로봇 회사가 몸을 만들어 고객에게 팝니다. 두뇌는 이 흐름에 끼어들지 않습니다. 두뇌는 로봇에",
    "실려서 같이 팔리지만, 파는 회사는 따로 있습니다. NVIDIA 칩을 사서 로봇을 파는 회사와,",
    "NVIDIA 가 칩을 파는 상대는 다릅니다.",
    "",
    "그래서 그림에서 두뇌를 세 번째 층에 두었습니다. 순서가 아니라 위치입니다. 두뇌는 완성 로봇에",
    "붙어서 고객에게 도착하지만, 돈은 완성 로봇 회사가 아니라 칩·모델 회사로 갈라져 들어갑니다.",
    "이 구조 때문에 로봇 한 대가 팔릴 때 세 회사가 동시에 웃습니다.",
    "",
    "### 3.3 층마다 다른 병목",
    "",
    "부품의 병목은 납기입니다. 하모닉 감속기는 주문에서 납품까지 26주가 걸립니다. 완성 로봇",
    "회사가 “내년에 1만 대”라고 말해도, 감속기 회사가 그만큼 만들 수 없다면 말은 숫자가 되지",
    "못합니다. 실제로 공개된 생산 계획을 감속기 생산 능력과 견줘 보면 계획이 앞서는 경우가 많습니다.",
    "",
    "완성 로봇의 병목은 신뢰성입니다. 한 번 잘 걷는 것과 8시간 동안 넘어지지 않는 것은 다릅니다.",
    "8시간 동안 넘어지지 않으려면 관절이 덜 마모되어야 하고, 배터리가 교체되어야 하고, 넘어졌을 때",
    "사람이 다치지 않아야 합니다. 이 세 가지는 부품과 규제가 같이 풀어야 하는 문제입니다.",
    "",
    "두뇌의 병목은 데이터입니다. 인터넷 글은 긁으면 되지만, 로봇이 물건을 잡는 데이터는 긁을 곳이",
    "없습니다. 텔레오퍼레이션으로 모으면 사람이 1시간 일한 만큼 데이터가 1시간 쌓입니다. 사람을",
    "고용해서 데이터를 만드는 셈이고, 이 비용이 지금 두뇌 회사들의 가장 큰 지출입니다.",
    "",
    "고객의 병목은 규제입니다. 공장은 기존 안전 규정 안에서 로봇을 들일 수 있지만, 가정은",
    "규정이 없습니다. 규정이 없는 것은 자유가 아니라 위험입니다. 사고가 나면 무엇으로 판단할지",
    "아무도 모르기 때문입니다. 6장에서 따로 다룹니다.",
    "",
    "## 4장 부품 — 원가의 76%",
    "",
    "표 3. 대당 부품 원가 비중 (%, 공개 자료 평균)",
    "",
    "| 부품 | 비중 | 대표 공급사 | 병목 |",
    "|---|---|---|---|",
    "| 액추에이터 | 31 | Maxon · 자체 조달 | 소형화 · 발열 |",
    "| 감속기 | 24 | Harmonic Drive · Nabtesco | 납기 26주 |",
    "| 센서 | 12 | ATI · 자체 | 힘·촉각 교정 |",
    "| 배터리 | 9 | Samsung SDI | 2~3시간 |",
    "| 기타 | 24 | — | 배선 · 구조 · 열관리 |",
    "| 합계 | 100 | | |",
    "",
    "값이 나가는 네 부품이 원가의 76% 입니다. 나머지 24%는 배선, 구조 부품, 열관리입니다.",
    "흔히 “로봇이 비싼 이유는 손”이라고 말하지만, 표를 보면 손보다 다리와 팔의 관절이 더",
    "비쌉니다. 손가락 하나에 들어가는 소형 액추에이터는 개당 값은 싸지만 열다섯 개가 들어가면",
    "큰 돈이 됩니다. 손이 비싼 것은 부품 값이 아니라 개수 때문입니다.",
    "",
    "### 4.1 액추에이터",
    "",
    "액추에이터는 전기를 힘으로 바꾸는 부품입니다. 회전형과 직선형이 있고, 휴머노이드 관절에는",
    "둘 다 들어갑니다. 값의 절반은 모터가 아니라 감속기와 드라이버입니다. 요즘은 모터·감속기·",
    "드라이버를 한 몸에 넣은 일체형 관절 모듈이 늘고 있습니다. 일체형은 조립이 쉽고 배선이",
    "줄지만, 고장이 나면 관절을 통째로 바꿔야 합니다.",
    "",
    "가장 어려운 곳은 손가락입니다. 손가락 관절은 작고, 힘은 충분해야 하고, 열을 내보낼 공간이",
    "없습니다. 이 세 가지를 동시에 만족하는 모터는 아직 비쌉니다. 손 자유도가 회사마다 4에서",
    "22까지 벌어진 이유가 여기 있습니다. 많이 넣고 싶지만 넣을수록 비싸고 뜨거워집니다.",
    "",
    "### 4.2 감속기",
    "",
    "감속기는 모터의 빠른 회전을 느리고 강한 회전으로 바꿉니다. 하모닉 감속기는 얇고 정밀해서",
    "관절에 쓰이고, RV 감속기는 크고 튼튼해서 산업용 로봇에 쓰입니다. 휴머노이드는 하모닉 쪽",
    "수요가 큽니다. 문제는 생산입니다. 정밀 가공이라 설비를 늘리는 데 시간이 걸리고, 그래서 납기가",
    "길어집니다.",
    "",
    "납기 26주는 이 글에서 가장 자주 인용하게 될 숫자입니다. 완성 로봇 회사의 생산 계획이",
    "감속기 납기보다 짧으면 그 계획은 광고입니다. 투자자나 고객이 “언제 받을 수 있나”를 물을 때,",
    "감속기 회사의 납기표를 같이 보면 답이 나오는 경우가 많습니다.",
    "",
    "### 4.3 센서와 배터리",
    "",
    "센서는 힘과 촉각입니다. 사람 손은 누르는 힘을 손끝에서 느끼고, 그 감각으로 미끄러짐을",
    "잡습니다. 로봇은 이 감각이 없으면 물건을 으스러뜨리거나 떨어뜨립니다. 힘 센서는 관절에,",
    "촉각 센서는 손끝에 들어갑니다. 교정이 어려워서 센서를 사는 것보다 쓰는 법을 익히는 데",
    "시간이 더 걸립니다.",
    "",
    "배터리는 2~3시간입니다. 8시간 교대조에 두세 번 갈아야 합니다. 그래서 대부분의 현장 로봇은",
    "배터리를 갈아 끼우는 방식으로 설계합니다. 가정용은 그렇게 할 수 없습니다. 가정용 로봇이",
    "어려운 이유의 절반은 배터리이고, 나머지 절반은 소음입니다.",
    "",
    "## 5장 두뇌 (모델·칩)",
    "",
    "두뇌는 두 조각입니다. 무엇을 할지 정하는 모델과, 그 모델을 돌리는 칩입니다. 이 둘을 같이",
    "가진 회사는 드물고, 대부분은 하나를 사서 씁니다. 완성 로봇 10곳을 공개 자료로 나누면",
    "자체 모델 4곳, 외부 칩 + 자체 학습 3곳, 외부 모델 임차 2곳, 미공개 1곳입니다.",
    "",
    "자체 모델을 가진 곳은 Tesla, Figure, 1X, Unitree 입니다. Tesla 는 자동차에서 쓰던 인식·판단",
    "모델을 옮겼다고 말합니다. Figure 는 Helix 라는 이름으로 자체 모델을 공개했습니다. 1X 는",
    "가정용을 겨냥해 자체 모델을 씁니다. Unitree 는 연구용으로 값을 낮추기 위해 자체 모델을",
    "얇게 얹습니다.",
    "",
    "외부 칩 + 자체 학습은 Agility, Apptronik, UBTech 입니다. NVIDIA 칩을 사고, 그 위에서 자기",
    "데이터로 학습합니다. 칩은 사도 데이터는 살 수 없으니, 이 방식이 현실적인 절충입니다.",
    "NVIDIA 는 GR00T 라는 파운데이션 모델과 Jetson Thor 라는 로봇용 칩을 같이 팝니다.",
    "",
    "외부 모델 임차는 Neura 와 Agile Robots 입니다. 모델을 직접 만들지 않고 큰 회사 모델을",
    "가져다 씁니다. 값이 싸고 빨리 시작할 수 있지만, 모델을 바꾸려면 다시 계약해야 합니다.",
    "미공개는 Boston Dynamics 한 곳입니다.",
    "",
    "### 5.1 데이터가 진짜 병목",
    "",
    "모델을 만드는 비용보다 데이터를 모으는 비용이 큽니다. 로봇 데이터는 사람이 로봇을 조종해서",
    "모읍니다. 조종 1시간이 데이터 1시간입니다. 언어 모델이 인터넷 전체를 읽은 것과 비교하면",
    "출발선이 다릅니다. 그래서 요즘 두뇌 회사들이 하는 일은 모델 연구가 아니라 데이터 공장 짓기입니다.",
    "",
    "시뮬레이션으로 데이터를 늘리는 방법도 있습니다. 다만 시뮬레이션과 현실의 차이를 메우는",
    "작업이 필요하고, 그 차이가 손끝의 미끄러짐처럼 작은 곳에서 크게 드러납니다. 시뮬레이션",
    "데이터는 양을 늘리는 데는 강하고, 질을 보장하는 데는 약합니다.",
    "",
    "### 5.2 칩과 전력",
    "",
    "Jetson Thor 는 40~130 W 를 씁니다. 배터리가 2~3시간인 기체에서 두뇌가 전력의 3분의 1을",
    "먹는 셈입니다. 모델을 크게 만들수록 잘하지만 더 뜨거워지고 더 빨리 방전됩니다. 두뇌의",
    "성능 경쟁은 결국 전력과 발열 경쟁이고, 이 경쟁은 부품 층의 액추에이터 발열 문제와 같은",
    "자리에서 만납니다.",
    "",
    "## 6장 규제",
    "",
    "휴머노이드 전용 규정은 아직 없습니다. 있는 것은 산업용 로봇 규정과 인공지능 규정이고,",
    "휴머노이드는 그 사이에 걸쳐 있습니다. 이 틈이 지금은 사업 기회이고, 사고가 나면 책임",
    "공백이 됩니다.",
    "",
    "표 4. 지역별 규제 (2026-11 기준)",
    "",
    "| 지역 | 규정 | 단계 | 로봇에 미치는 것 |",
    "|---|---|---|---|",
    "| EU | AI Act 고위험 조항 | 적용 준비 | 위험성 평가 · 기록 · 인간 감독 |",
    "| 미국 | 연방 규정 없음 · OSHA | 산업별 | 공장은 기존 안전 규정을 따름 |",
    "| 한국 | 산업안전보건법 · 로봇 안전 인증 | 시행 | 협동 작업 안전 거리 |",
    "| 일본 | 로봇 안전 가이드라인 | 권고 | 부품사가 먼저 인증을 받음 |",
    "",
    "EU AI Act 는 2024년에 제정되었고, 고위험 조항은 2026~2027년에 단계적으로 적용됩니다.",
    "휴머노이드가 고위험으로 분류될 가능성이 높습니다. 고위험으로 분류되면 위험성 평가, 기록",
    "보관, 인간 감독 장치가 필요합니다. 로봇 회사 입장에서는 문서 작업이 늘고, 그 문서를",
    "감당할 수 있는 회사만 유럽에 팔 수 있게 됩니다.",
    "",
    "미국은 연방 규정이 없습니다. 공장은 OSHA 의 일반 조항을 따르고, 주마다 다릅니다. 규정이",
    "없다는 것은 빨리 팔 수 있다는 뜻이고, 동시에 사고가 났을 때 판단 기준이 없다는 뜻입니다.",
    "한국은 산업안전보건법과 로봇 안전 인증이 있고, 협동 작업에서 사람과의 거리를 요구합니다.",
    "일본은 가이드라인이 권고 수준이지만, 부품사들이 먼저 인증을 받아 두는 전략을 씁니다.",
    "",
    "책임 소재는 아직 비어 있습니다. 로봇이 사람을 다치게 했을 때, 몸을 만든 회사, 칩을 만든",
    "회사, 모델을 학습시킨 회사, 데이터를 넣은 고객 중 누가 책임지는지 정한 규정이 없습니다.",
    "이 공백이 메워지는 시점이 산업의 속도를 정할 것입니다. 보험사가 먼저 움직이면 규정보다",
    "빠를 수 있습니다. 실제로 몇몇 보험사는 이미 휴머노이드 전용 조항을 검토하고 있습니다.",
    "",
    "## 7장 전망",
    "",
    "세 가지 경우를 적습니다. 낙관은 표보다 30% 위, 기본은 표 그대로, 회의는 표의 절반입니다.",
    "숫자를 정확히 맞히려는 것이 아니라, 어느 쪽으로 틀리면 무엇이 먼저 무너지는지 보려는 것입니다.",
    "",
    "낙관은 2030년 18만 대에서 23만 대로 갑니다. 전제는 두 가지입니다. 감속기 생산이 두 배로",
    "늘고, 가정용 안전 규정이 2029년 안에 생깁니다. 둘 다 지금은 근거가 약합니다. 특히 감속기",
    "생산은 설비 투자 결정에서 실제 생산까지 2년이 걸립니다.",
    "",
    "기본은 표 그대로입니다. 공장과 창고가 시장의 대부분이고, 가정은 시험 단계에 머뭅니다.",
    "이 경우 로봇 회사보다 부품 회사가 먼저 돈을 법니다. 로봇 한 대가 팔릴 때마다 부품은",
    "확정으로 팔리지만, 로봇 회사는 그 한 대의 값을 받기까지 몇 달을 기다립니다.",
    "",
    "회의는 표의 절반입니다. 전제는 배터리와 안전 규정이 2028년까지 풀리지 않는 것입니다.",
    "이 경우에도 부품 회사는 산업용 로봇과 협동로봇 물량으로 버팁니다. 완성 로봇 회사 가운데",
    "자체 모델과 자체 자금이 없는 곳은 이 경우에 먼저 정리됩니다.",
    "",
    "지켜볼 숫자는 네 개입니다.",
    "",
    "1. 하모닉 감속기 납기 — 26주가 20주 아래로 내려가면 생산이 실제로 늘고 있다는 신호입니다.",
    "2. 공개 시연 가운데 8시간 이상 현장 시연의 비율 — 무대 시연은 값이 없습니다.",
    "3. 대당 평균 단가 — 30만 달러 아래로 내려가면 창고 시장이 열립니다.",
    "4. 휴머노이드 사고의 책임을 정한 첫 판례 — 규정보다 이쪽이 먼저 올 수 있습니다.",
    "",
    "정리하면 이렇습니다. 지금 이 산업은 로봇이 똑똑해져서 커지는 것이 아니라, 부품이 싸지고",
    "납기가 짧아져서 커집니다. 두뇌는 그 위에 얹히는 이야기이고, 아직은 데이터를 얼마나",
    "모을 수 있는지의 싸움입니다. 다음 조사에서는 부품사 납기표와 두뇌 회사의 데이터 비용을",
    "먼저 보면 좋겠습니다.",
    "",
    "---",
    "",
    "## 부록 — 쓴 자료",
    "",
    "- Tesla AI Day (2022, 2024) 자막 — Optimus 손·관절 수치, 1장·2장.",
    "- Tesla 4Q 주주 서한 (2025) — 생산 계획, 1장.",
    "- Figure · BMW Spartanburg 투입 발표 (2025) — 2장.",
    "- Agility · GXO 물류 시연 (2025) — 2장.",
    "- NVIDIA GR00T N1 발표 (2025) — 5장.",
    "- π0 논문 (2024) — 5장.",
    "- USPTO 특허 40건 (손가락 액추에이터, 일체형 관절) — 4장.",
    "",
    "자료 63건의 전체 목록은 같은 폴더의 sources.csv 에 있습니다."
  ].join("\n");


  // ---------------------------------------------------------------- T-203 robotics-structure.md, 16:30 (short)
  const SHORT_MD = [
    "# 로봇 산업 구조 — 요약",
    "",
    "> T-203 · 2026-11-28 · 원문 4,800 단어 → 900 단어",
    ">",
    "> 장마다 차트 하나와 세 줄. 차트는 같은 폴더의 charts.html 에 있고, 번호는 그 문서의 그림 번호입니다.",
    "",
    "한 문장으로 줄이면 이렇습니다. 부품이 싸지고 납기가 짧아져서 시장이 커지고, 두뇌는 그 위에",
    "얹히는 이야기이며, 아직은 데이터를 얼마나 모으는지의 싸움입니다. 아래 일곱 장이 이 문장을",
    "풀어 쓴 것이고, 각 장은 차트 하나와 세 줄로 끝납니다.",
    "",
    "줄이는 방식은 이렇습니다. 숫자와 결론은 남기고, 근거 문단과 인용은 버렸습니다. 버린 것은",
    "원문에 그대로 있으니, 반박하실 때는 원문을 보시는 편이 빠릅니다. 요약에는 반박할 근거가",
    "없습니다.",
    "",
    "## 1장 시장 — 차트: charts.html · 그림 1, 시장 규모(막대)",
    "",
    "- 2024년 24억 달러에서 2030년 380억 달러로, 연 58% 씩 커집니다. 6년에 16배입니다.",
    "- 대수는 3,100대에서 18만 대로 늘고, 평균 단가는 77만 달러에서 21만 달러로 내려갑니다.",
    "  두 숫자가 곱해져서 시장이 되므로, 단가가 안 내려가면 380억은 나오지 않습니다.",
    "- 그래서 2030년 숫자가 이 글에서 가장 믿기 어려운 숫자입니다. 출하와 단가 가운데 하나만 틀려도",
    "  절반이 됩니다.",
    "",
    "## 2장 업체 — 차트: charts.html · 그림 2, 업체 비교(점)",
    "",
    "- 공개 자료로 확인되는 18곳입니다. 완성 로봇 10, 부품 5, 두뇌 3이고, 나라로는 미국이 8곳입니다.",
    "- Tesla 는 시연 22건에 손 자유도 22로, 사람 손(21~24)에 가장 가까운 손을 가졌습니다. 다만 시연의",
    "  절반 이상이 무대 위입니다.",
    "- Agility 는 시연 30건으로 가장 많고 손 자유도는 4입니다. 상자를 옮기는 일에는 손가락이 필요",
    "  없습니다. 시연 수는 양이지 질이 아니라는 것을 이 두 회사가 같이 보여 줍니다.",
    "",
    "## 3장 공급망 — 차트: charts.html · 그림 3, 네 층 흐름",
    "",
    "- 부품 → 완성 로봇 → 두뇌 → 고객 순서로 물건이 흐르고, 돈은 반대로 갑니다. 고객이 낸 돈이",
    "  세 층을 거쳐 부품사까지 옵니다.",
    "- 두뇌는 로봇에 실려서 팔리지만 파는 회사가 다릅니다. 한 대가 팔리면 완성 로봇·칩·모델 세",
    "  회사가 동시에 웃습니다.",
    "- 병목은 층마다 다릅니다. 부품은 납기, 완성 로봇은 8시간 신뢰성, 두뇌는 데이터, 고객은 규제입니다.",
    "",
    "## 4장 부품 — 차트: charts.html · 그림 4, 부품 원가 비중",
    "",
    "- 액추에이터 31%, 감속기 24%, 센서 12%, 배터리 9% 로, 값이 나가는 네 부품이 원가의 76% 입니다.",
    "- 손이 비싼 것은 부품 값이 아니라 개수 때문입니다. 손가락 하나에 소형 액추에이터가 열다섯 개",
    "  들어가고, 좁은 곳에서 힘과 열을 동시에 잡아야 합니다.",
    "- 감속기 납기는 26주입니다. 완성 로봇 회사의 생산 계획이 이 숫자보다 짧으면 그 계획은 광고입니다.",
    "",
    "## 5장 두뇌 (모델·칩) — 차트: charts.html · 그림 5, 두뇌 조달 방식",
    "",
    "- 완성 로봇 10곳 가운데 자체 모델 4, 외부 칩 + 자체 학습 3, 외부 모델 임차 2, 미공개 1 입니다.",
    "- 병목은 모델이 아니라 데이터입니다. 로봇을 조종해 모으면 조종 1시간이 데이터 1시간이고,",
    "  인터넷 글처럼 긁어 모을 곳이 없습니다.",
    "- 칩은 40~130 W 를 씁니다. 배터리 2~3시간짜리 기체에서 두뇌가 전력의 3분의 1을 먹으므로,",
    "  두뇌의 성능 경쟁은 결국 전력과 발열 경쟁입니다.",
    "",
    "## 6장 규제 — 차트 없음 (숫자가 없는 장입니다)",
    "",
    "- 휴머노이드 전용 규정은 아직 없습니다. 산업용 로봇 규정과 인공지능 규정 사이에 걸쳐 있고,",
    "  지금은 그 틈이 사업 기회입니다.",
    "- EU 는 AI Act 고위험 조항을 2026~2027년에 적용합니다. 위험성 평가와 기록을 만들 수 없는",
    "  회사는 유럽에 팔 수 없습니다.",
    "- 사고 책임은 비어 있습니다. 몸·칩·모델·데이터 가운데 누구인지 정한 규정이 없고, 보험사가",
    "  규정보다 먼저 움직일 수 있습니다.",
    "",
    "## 7장 전망 — 차트 없음",
    "",
    "- 낙관 23만 대, 기본 18만 대, 회의 9만 대입니다. 어느 쪽이든 부품 회사가 먼저 돈을 법니다.",
    "- 지켜볼 숫자는 넷입니다. 감속기 납기 26주, 8시간 현장 시연의 비율, 대당 단가 30만 달러, 첫 책임 판례.",
    "- 결론은 “사라·팔아라”가 아니라 “부품 납기표를 먼저 보자”입니다. 두뇌는 그 위에 얹히는 이야기입니다.",
    "",
    "## 원문에서 버린 것",
    "",
    "- 각 장의 근거 문단과 인용. 숫자와 결론만 남겼습니다.",
    "- 회사별 시연 장면 목록, 특허 40건의 요약, 규제 조문 인용.",
    "- 반박은 원문 robotics-structure.md 에서 해 주세요.",
    "",
    "## 다음에 할 일",
    "",
    "- 부품 5곳의 납기표를 분기마다 다시 받아 표를 갱신합니다.",
    "- 공개 시연 가운데 8시간 이상 현장 시연만 따로 세는 표를 만듭니다.",
    "- 가정용 안전 규정 초안이 나오면 6장을 다시 씁니다."
  ].join("\n");

  // ---------------------------------------------------------------- T-203 robotics-structure.html, 15:20
  // The same long report as a printed page: body is rendered from LONG_MD, so the two
  // files cannot drift apart. Inline <style>, no script, no external request.
  const REPORT_HTML = page(
    "",
    "",
    '<div class="doc">' + md(LONG_MD) + "</div>",
    "robotics-structure.md 와 같은 글입니다 · 인라인 스타일만 · T-203 Executor, 15:20"
  );

  // ---------------------------------------------------------------- T-203 charts.html, 16:30
  const CHARTS_HTML = page(
    "로봇 산업 구조 — 차트 5개",
    "T-203 · 2026-11-28 · robotics-structure.md (4,800 → 900 단어) · 인라인 SVG, CDN 없음",
    [
      '<figure id="c1">',
      "  <h2>그림 1. 휴머노이드 시장 규모 (억 달러)</h2>",
      '  <p class="sub">2024 24 · 2026 61 · 2028 152 · 2030 380</p>',
      '  <svg viewBox="0 0 640 300" role="img" aria-label="연도별 시장 규모 막대 차트. 2024년 24억 달러에서 2030년 380억 달러로 늘어납니다.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="64" y1="197" x2="612" y2="197"/>',
      '      <line x1="64" y1="145" x2="612" y2="145"/>',
      '      <line x1="64" y1="92" x2="612" y2="92"/>',
      '      <line x1="64" y1="40" x2="612" y2="40"/>',
      "    </g>",
      '    <line x1="64" y1="250" x2="612" y2="250" stroke="#a1a1aa"/>',
      '    <g fill="#71717a" font-size="10.5" text-anchor="end">',
      '      <text x="56" y="254">0</text>',
      '      <text x="56" y="200">100</text>',
      '      <text x="56" y="148">200</text>',
      '      <text x="56" y="95">300</text>',
      '      <text x="56" y="43">400</text>',
      "    </g>",
      '    <text x="64" y="26" fill="#71717a" font-size="10.5">억 달러</text>',
      "    <g>",
      '      <rect x="94" y="237" width="76" height="13" fill="#c7c7cc"/>',
      '      <rect x="231" y="218" width="76" height="32" fill="#a1a1aa"/>',
      '      <rect x="368" y="170" width="76" height="80" fill="#52525b"/>',
      '      <rect x="505" y="50" width="76" height="200" fill="#d92d32"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" font-weight="600" text-anchor="middle">',
      '      <text x="132" y="229">24</text>',
      '      <text x="269" y="210">61</text>',
      '      <text x="406" y="162">152</text>',
      '      <text x="543" y="42">380</text>',
      "    </g>",
      '    <g fill="#52525b" font-size="11" text-anchor="middle">',
      '      <text x="132" y="270">2024</text>',
      '      <text x="269" y="270">2026</text>',
      '      <text x="406" y="270">2028</text>',
      '      <text x="543" y="270">2030</text>',
      "    </g>",
      "  </svg>",
      "  <figcaption>막대는 시장 규모만 그렸습니다. 대수와 단가는 표 1 에 있습니다. 2030년 막대만 색을 달리한 것은 이 숫자가 추정이기 때문입니다.</figcaption>",
      "</figure>",

      '<figure id="c2">',
      "  <h2>그림 2. 업체 비교 — 공개 시연 수 × 손 자유도</h2>",
      '  <p class="sub">점 하나가 회사 하나 · 오른쪽으로 갈수록 시연이 많고, 위로 갈수록 손이 정교합니다</p>',
      '  <svg viewBox="0 0 640 300" role="img" aria-label="업체 비교 산점도. Tesla 는 시연 22건에 손 자유도 22로 가장 위쪽에 있습니다.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="64" y1="180" x2="612" y2="180"/>',
      '      <line x1="64" y1="110" x2="612" y2="110"/>',
      '      <line x1="64" y1="40" x2="612" y2="40"/>',
      '      <line x1="246" y1="40" x2="246" y2="250"/>',
      '      <line x1="428" y1="40" x2="428" y2="250"/>',
      "    </g>",
      '    <line x1="64" y1="250" x2="612" y2="250" stroke="#a1a1aa"/>',
      '    <line x1="64" y1="40" x2="64" y2="250" stroke="#a1a1aa"/>',
      '    <g fill="#71717a" font-size="10.5" text-anchor="end">',
      '      <text x="56" y="254">0</text>',
      '      <text x="56" y="184">8</text>',
      '      <text x="56" y="114">16</text>',
      '      <text x="56" y="44">24</text>',
      "    </g>",
      '    <g fill="#71717a" font-size="10.5" text-anchor="middle">',
      '      <text x="64" y="266">0</text>',
      '      <text x="246" y="266">10</text>',
      '      <text x="428" y="266">20</text>',
      '      <text x="612" y="266">30</text>',
      "    </g>",
      '    <text x="64" y="24" fill="#71717a" font-size="10.5">손 자유도</text>',
      '    <text x="612" y="286" fill="#71717a" font-size="10.5" text-anchor="end">공개 시연 수</text>',
      '    <g fill="#52525b">',
      '      <circle cx="393" cy="110" r="5"/>',
      '      <circle cx="612" cy="215" r="5"/>',
      '      <circle cx="228" cy="162" r="5"/>',
      '      <circle cx="539" cy="197" r="5"/>',
      '      <circle cx="320" cy="145" r="5"/>',
      "    </g>",
      '    <circle cx="466" cy="58" r="7" fill="#d92d32"/>',
      '    <circle cx="466" cy="58" r="12" fill="none" stroke="#d92d32" stroke-opacity=".35"/>',
      '    <g fill="#18181b" font-size="11">',
      '      <text x="480" y="63" fill="#d92d32" font-weight="700">Tesla 22×22</text>',
      '      <text x="393" y="98" text-anchor="middle">Figure 18×16</text>',
      '      <text x="604" y="211" text-anchor="end">Agility 30×4</text>',
      '      <text x="228" y="150" text-anchor="middle">1X 9×10</text>',
      '      <text x="531" y="193" text-anchor="end">Unitree 26×6</text>',
      '      <text x="320" y="133" text-anchor="middle">UBTech 14×12</text>',
      "    </g>",
      "  </svg>",
      "  <figcaption>가로는 공개된 시연 장면 수, 세로는 공개된 손 자유도입니다. 무대 시연과 현장 시연을 구분하지 않았으니, 오른쪽 끝이 강한 회사라는 뜻은 아닙니다.</figcaption>",
      "</figure>",

      '<figure id="c3">',
      "  <h2>그림 3. 공급망 — 네 층이 흐르는 방향</h2>",
      '  <p class="sub">물건은 왼쪽에서 오른쪽으로 · 돈은 오른쪽에서 왼쪽으로</p>',
      '  <svg viewBox="0 0 680 250" role="img" aria-label="공급망 흐름도. 부품에서 완성 로봇, 두뇌, 고객으로 이어집니다.">',
      "    <defs>",
      '      <marker id="a3" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">',
      '        <path d="M0 0 L10 5 L0 10 z" fill="#52525b"/>',
      "      </marker>",
      "    </defs>",
      '    <g fill="#fff" stroke="#a1a1aa">',
      '      <rect x="20" y="52" width="130" height="150" rx="6"/>',
      '      <rect x="190" y="52" width="130" height="150" rx="6"/>',
      '      <rect x="360" y="52" width="130" height="150" rx="6"/>',
      '      <rect x="530" y="52" width="130" height="150" rx="6"/>',
      "    </g>",
      '    <g stroke="#c7c7cc">',
      '      <line x1="30" y1="82" x2="140" y2="82"/>',
      '      <line x1="200" y1="82" x2="310" y2="82"/>',
      '      <line x1="370" y1="82" x2="480" y2="82"/>',
      '      <line x1="540" y1="82" x2="650" y2="82"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="12.5" font-weight="700" text-anchor="middle">',
      '      <text x="85" y="72">부품</text>',
      '      <text x="255" y="72">완성 로봇</text>',
      '      <text x="425" y="72">두뇌</text>',
      '      <text x="595" y="72">고객</text>',
      "    </g>",
      '    <g fill="#52525b" font-size="10.5" text-anchor="middle">',
      '      <text x="85" y="104">하모닉 감속기</text>',
      '      <text x="85" y="124">액추에이터</text>',
      '      <text x="85" y="144">촉각 센서</text>',
      '      <text x="85" y="164">배터리</text>',
      '      <text x="255" y="104">Tesla Optimus</text>',
      '      <text x="255" y="124">Figure 02</text>',
      '      <text x="255" y="144">Unitree G1</text>',
      '      <text x="255" y="164">18곳 중 10곳</text>',
      '      <text x="425" y="104">NVIDIA GR00T</text>',
      '      <text x="425" y="124">Jetson Thor</text>',
      '      <text x="425" y="144">자체 모델</text>',
      '      <text x="425" y="164">10곳 중 7곳</text>',
      '      <text x="595" y="104">자동차 공장</text>',
      '      <text x="595" y="124">물류 창고</text>',
      '      <text x="595" y="144">가정 (시험)</text>',
      '      <text x="595" y="164">2030년의 절반</text>',
      "    </g>",
      '    <g stroke="#52525b" stroke-width="1.5" marker-end="url(#a3)">',
      '      <line x1="152" y1="127" x2="184" y2="127"/>',
      '      <line x1="322" y1="127" x2="354" y2="127"/>',
      '      <line x1="492" y1="127" x2="524" y2="127"/>',
      "    </g>",
      "  </svg>",
      "  <figcaption>두뇌를 세 번째에 둔 것은 순서가 아니라 위치입니다. 두뇌는 로봇에 실려 도착하지만, 돈은 칩·모델 회사로 갈라져 들어갑니다.</figcaption>",
      "</figure>",

      '<figure id="c4">',
      "  <h2>그림 4. 대당 부품 원가 비중 (%)</h2>",
      '  <p class="sub">값이 나가는 네 부품이 원가의 76%</p>',
      '  <svg viewBox="0 0 640 260" role="img" aria-label="부품 원가 비중 가로 막대 차트. 액추에이터 31퍼센트, 기타 24퍼센트, 감속기 24퍼센트, 센서 12퍼센트, 배터리 9퍼센트.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="80" y1="34" x2="80" y2="238"/>',
      '      <line x1="202" y1="34" x2="202" y2="238"/>',
      '      <line x1="325" y1="34" x2="325" y2="238"/>',
      '      <line x1="447" y1="34" x2="447" y2="238"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" text-anchor="end">',
      '      <text x="70" y="59">액추에이터</text>',
      '      <text x="70" y="99">감속기</text>',
      '      <text x="70" y="139">센서</text>',
      '      <text x="70" y="179">배터리</text>',
      '      <text x="70" y="219">기타</text>',
      "    </g>",
      "    <g>",
      '      <rect x="80" y="44" width="380" height="22" fill="#d92d32"/>',
      '      <rect x="80" y="84" width="294" height="22" fill="#52525b"/>',
      '      <rect x="80" y="124" width="147" height="22" fill="#a1a1aa"/>',
      '      <rect x="80" y="164" width="110" height="22" fill="#a1a1aa"/>',
      '      <rect x="80" y="204" width="294" height="22" fill="#e4e4e7"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" font-weight="600">',
      '      <text x="468" y="59">31</text>',
      '      <text x="382" y="99">24</text>',
      '      <text x="235" y="139">12</text>',
      '      <text x="198" y="179">9</text>',
      '      <text x="382" y="219" fill="#52525b">24</text>',
      "    </g>",
      '    <text x="80" y="250" fill="#71717a" font-size="10.5">%</text>',
      "  </svg>",
      "  <figcaption>공개 자료 여섯 곳의 평균입니다. 합계가 100 이 되도록 기타를 역산했습니다. 기타는 배선·구조·열관리입니다.</figcaption>",
      "</figure>",

      '<figure id="c5">',
      "  <h2>그림 5. 두뇌 조달 방식 (완성 로봇 10곳)</h2>",
      '  <p class="sub">자체 모델 4 · 외부 칩 + 자체 학습 3 · 외부 모델 임차 2 · 미공개 1</p>',
      '  <svg viewBox="0 0 640 230" role="img" aria-label="두뇌 조달 방식 가로 막대 차트. 자체 모델 4곳, 외부 칩과 자체 학습 3곳, 외부 모델 임차 2곳, 미공개 1곳.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="170" y1="34" x2="170" y2="196"/>',
      '      <line x1="265" y1="34" x2="265" y2="196"/>',
      '      <line x1="360" y1="34" x2="360" y2="196"/>',
      '      <line x1="455" y1="34" x2="455" y2="196"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" text-anchor="end">',
      '      <text x="160" y="59">자체 모델</text>',
      '      <text x="160" y="99">외부 칩 + 자체 학습</text>',
      '      <text x="160" y="139">외부 모델 임차</text>',
      '      <text x="160" y="179">미공개</text>',
      "    </g>",
      "    <g>",
      '      <rect x="170" y="44" width="380" height="22" fill="#d92d32"/>',
      '      <rect x="170" y="84" width="285" height="22" fill="#52525b"/>',
      '      <rect x="170" y="124" width="190" height="22" fill="#a1a1aa"/>',
      '      <rect x="170" y="164" width="95" height="22" fill="#a1a1aa"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" font-weight="600">',
      '      <text x="558" y="59">4</text>',
      '      <text x="463" y="99">3</text>',
      '      <text x="368" y="139">2</text>',
      '      <text x="273" y="179">1</text>',
      "    </g>",
      '    <text x="170" y="212" fill="#71717a" font-size="10.5">곳 (10곳 중)</text>',
      "  </svg>",
      "  <figcaption>자체 모델은 Tesla, Figure, 1X, Unitree 입니다. 외부 칩을 사서 자기 데이터로 학습하는 쪽이 늘고 있습니다. 칩은 사도 데이터는 살 수 없기 때문입니다.</figcaption>",
      "</figure>"
    ].join("\n"),
    "인라인 SVG 5개 · 외부 요청 0건 · T-203 Executor, 16:30"
  );

  // ---------------------------------------------------------------- T-204 reports/road-leak-flow.html, 17:40
  const FLOW_HTML = page(
    "road-leak 실험 흐름",
    "T-204 · 2026-11-28 · 실험 단계 다섯, 그림 넷 · T-188 visual.html 의 색과 축 양식",
    [
      '<figure id="f1">',
      "  <h2>그림 1. 실험이 흐르는 길</h2>",
      '  <p class="sub">수집 → 전처리 → 모델 → 설명 → 보고서</p>',
      '  <svg viewBox="0 0 720 220" role="img" aria-label="실험 흐름도. 수집, 전처리, 모델, 설명, 보고서 다섯 단계.">',
      "    <defs>",
      '      <marker id="a1" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">',
      '        <path d="M0 0 L10 5 L0 10 z" fill="#52525b"/>',
      "      </marker>",
      "    </defs>",
      '    <g fill="#fff" stroke="#a1a1aa">',
      '      <rect x="20" y="46" width="120" height="130" rx="6"/>',
      '      <rect x="160" y="46" width="120" height="130" rx="6"/>',
      '      <rect x="300" y="46" width="120" height="130" rx="6"/>',
      '      <rect x="440" y="46" width="120" height="130" rx="6"/>',
      '      <rect x="580" y="46" width="120" height="130" rx="6"/>',
      "    </g>",
      '    <g stroke="#c7c7cc">',
      '      <line x1="30" y1="76" x2="130" y2="76"/>',
      '      <line x1="170" y1="76" x2="270" y2="76"/>',
      '      <line x1="310" y1="76" x2="410" y2="76"/>',
      '      <line x1="450" y1="76" x2="550" y2="76"/>',
      '      <line x1="590" y1="76" x2="690" y2="76"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="12.5" font-weight="700" text-anchor="middle">',
      '      <text x="80" y="66">수집</text>',
      '      <text x="220" y="66">전처리</text>',
      '      <text x="360" y="66">모델</text>',
      '      <text x="500" y="66">설명</text>',
      '      <text x="640" y="66">보고서</text>',
      "    </g>",
      '    <g fill="#52525b" font-size="10.5" text-anchor="middle">',
      '      <text x="80" y="98">도로 센서 12구간</text>',
      '      <text x="80" y="118">2025-06 – 09</text>',
      '      <text x="80" y="138">run 12개</text>',
      '      <text x="220" y="98">결측 보간</text>',
      '      <text x="220" y="118">누수 라벨</text>',
      '      <text x="220" y="138">5-fold 분할</text>',
      '      <text x="360" y="98">LightGBM</text>',
      '      <text x="360" y="118">5-fold CV</text>',
      '      <text x="360" y="138">AUC 0.85</text>',
      '      <text x="500" y="98">SHAP</text>',
      '      <text x="500" y="118">구간별 기여</text>',
      '      <text x="500" y="138">상위 4구간</text>',
      '      <text x="640" y="98">이 문서</text>',
      '      <text x="640" y="118">그림 4개</text>',
      '      <text x="640" y="138">CDN 없음</text>',
      "    </g>",
      '    <g stroke="#52525b" stroke-width="1.5" marker-end="url(#a1)">',
      '      <line x1="142" y1="111" x2="154" y2="111"/>',
      '      <line x1="282" y1="111" x2="294" y2="111"/>',
      '      <line x1="422" y1="111" x2="434" y2="111"/>',
      '      <line x1="562" y1="111" x2="574" y2="111"/>',
      "    </g>",
      "  </svg>",
      "  <figcaption>단계마다 남는 산출물이 있습니다. 다음 단계는 앞 단계의 산출물만 읽습니다. 그래서 어느 단계가 틀렸는지 되짚을 수 있습니다.</figcaption>",
      "</figure>",

      '<figure id="f2">',
      "  <h2>그림 2. 구간별 누수 기여 (SHAP, 상위 4개)</h2>",
      '  <p class="sub">R-07 38 · R-03 27 · R-11 19 · R-01 9 (12구간 합계의 %)</p>',
      '  <svg viewBox="0 0 640 240" role="img" aria-label="구간별 누수 기여 가로 막대 차트. R-07 38퍼센트, R-03 27퍼센트, R-11 19퍼센트, R-01 9퍼센트.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="196" y1="34" x2="196" y2="218"/>',
      '      <line x1="301" y1="34" x2="301" y2="218"/>',
      '      <line x1="406" y1="34" x2="406" y2="218"/>',
      '      <line x1="511" y1="34" x2="511" y2="218"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" text-anchor="end">',
      '      <text x="186" y="59">R-07</text>',
      '      <text x="186" y="101">R-03</text>',
      '      <text x="186" y="143">R-11</text>',
      '      <text x="186" y="185">R-01</text>',
      "    </g>",
      "    <g>",
      '      <rect x="196" y="44" width="380" height="22" fill="#d92d32"/>',
      '      <rect x="196" y="86" width="270" height="22" fill="#52525b"/>',
      '      <rect x="196" y="128" width="190" height="22" fill="#a1a1aa"/>',
      '      <rect x="196" y="170" width="90" height="22" fill="#a1a1aa"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" font-weight="600">',
      '      <text x="584" y="59">38</text>',
      '      <text x="474" y="101">27</text>',
      '      <text x="394" y="143">19</text>',
      '      <text x="294" y="185">9</text>',
      "    </g>",
      "  </svg>",
      "  <figcaption>값은 12구간 기여의 절대값 합을 100 으로 둔 몫입니다. 나머지 8구간이 7% 를 나눠 가집니다. R-07 은 12구간 가운데 하나인데 기여는 38% 입니다.</figcaption>",
      "</figure>",

      '<figure id="f3">',
      "  <h2>그림 3. fold 별 AUC</h2>",
      '  <p class="sub">5-fold · LightGBM · 낮은 fold 하나가 결론을 흔들지 않는지 보는 그림</p>',
      '  <svg viewBox="0 0 640 260" role="img" aria-label="5-fold AUC 막대 차트. 0.81, 0.84, 0.86, 0.83, 0.85.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="64" y1="81" x2="600" y2="81"/>',
      '      <line x1="64" y1="151" x2="600" y2="151"/>',
      "    </g>",
      '    <line x1="64" y1="220" x2="600" y2="220" stroke="#a1a1aa"/>',
      '    <g fill="#71717a" font-size="10.5" text-anchor="end">',
      '      <text x="56" y="84">0.90</text>',
      '      <text x="56" y="154">0.80</text>',
      '      <text x="56" y="224">0.70</text>',
      "    </g>",
      "    <g>",
      '      <rect x="80" y="121" width="54" height="99" fill="#a1a1aa"/>',
      '      <rect x="180" y="94" width="54" height="126" fill="#a1a1aa"/>',
      '      <rect x="280" y="76" width="54" height="144" fill="#52525b"/>',
      '      <rect x="380" y="103" width="54" height="117" fill="#a1a1aa"/>',
      '      <rect x="480" y="85" width="54" height="135" fill="#a1a1aa"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11" text-anchor="middle" font-weight="600">',
      '      <text x="107" y="113">0.81</text>',
      '      <text x="207" y="86">0.84</text>',
      '      <text x="307" y="68">0.86</text>',
      '      <text x="407" y="95">0.83</text>',
      '      <text x="507" y="77">0.85</text>',
      "    </g>",
      '    <g fill="#52525b" font-size="11" text-anchor="middle">',
      '      <text x="107" y="238">fold 1</text>',
      '      <text x="207" y="238">fold 2</text>',
      '      <text x="307" y="238">fold 3</text>',
      '      <text x="407" y="238">fold 4</text>',
      '      <text x="507" y="238">fold 5</text>',
      "    </g>",
      '    <text x="64" y="24" fill="#71717a" font-size="10.5">AUC</text>',
      "  </svg>",
      "  <figcaption>fold 사이 차이가 0.05 안쪽입니다. 한 fold 만 튀지 않으므로, 모델이 특정 구간 조합에 기대고 있지는 않다고 봅니다. 가장 높은 fold 3 에만 색을 넣었습니다. 0.90 선은 넘지 못했습니다.</figcaption>",
      "</figure>",

      '<figure id="f4">',
      "  <h2>그림 4. 월별 표본 수 (천 행)</h2>",
      '  <p class="sub">2025-06 18.4 · 07 22.1 · 08 19.3 · 09 24.8</p>',
      '  <svg viewBox="0 0 640 260" role="img" aria-label="월별 표본 수 꺾은선. 6월 18.4천, 7월 22.1천, 8월 19.3천, 9월 24.8천 행.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="80" y1="81" x2="600" y2="81"/>',
      '      <line x1="80" y1="150" x2="600" y2="150"/>',
      '      <line x1="80" y1="220" x2="600" y2="220"/>',
      "    </g>",
      '    <g fill="#71717a" font-size="10.5" text-anchor="end">',
      '      <text x="72" y="85">20</text>',
      '      <text x="72" y="154">10</text>',
      '      <text x="72" y="224">0</text>',
      "    </g>",
      '    <polyline points="120,93 260,67 400,86 540,48" fill="none" stroke="#d92d32" stroke-width="2"/>',
      '    <g fill="#d92d32">',
      '      <circle cx="120" cy="93" r="4"/>',
      '      <circle cx="260" cy="67" r="4"/>',
      '      <circle cx="400" cy="86" r="4"/>',
      '      <circle cx="540" cy="48" r="4"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11" text-anchor="middle" font-weight="600">',
      '      <text x="120" y="82">18.4</text>',
      '      <text x="260" y="56">22.1</text>',
      '      <text x="400" y="75">19.3</text>',
      '      <text x="540" y="37">24.8</text>',
      "    </g>",
      '    <g fill="#52525b" font-size="11" text-anchor="middle">',
      '      <text x="120" y="238">2025-06</text>',
      '      <text x="260" y="238">2025-07</text>',
      '      <text x="400" y="238">2025-08</text>',
      '      <text x="540" y="238">2025-09</text>',
      "    </g>",
      '    <text x="80" y="24" fill="#71717a" font-size="10.5">천 행</text>',
      "  </svg>",
      "  <figcaption>8월이 꺾이는 것은 센서 두 구간이 3주간 점검 중이었기 때문입니다. 결측 보간이 이 구간을 메우므로, 8월 지표는 다른 달보다 조금 약하게 봐야 합니다.</figcaption>",
      "</figure>"
    ].join("\n"),
    "인라인 SVG 4개 · 외부 요청 0건 · CDN 없음 · T-204 Executor, 17:40"
  );

  // ---------------------------------------------------------------- T-188 reports/visual.html, yesterday 17:30
  const VISUAL_HTML = page(
    "road-leak 결과 한 장",
    "khu-xai · 2026-11-27 · run 12개 SHAP 평균 · T-188",
    [
      '<figure id="v1">',
      "  <h2>그림 1. 특성 중요도 (SHAP 평균)</h2>",
      '  <p class="sub">수압 변화 41 · 야간 유량 33 · 관 나이 21 · 토양 습도 12 · 기온 6</p>',
      '  <svg viewBox="0 0 640 250" role="img" aria-label="특성 중요도 가로 막대 차트. 수압 변화 41, 야간 유량 33, 관 나이 21, 토양 습도 12, 기온 6.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="196" y1="34" x2="196" y2="228"/>',
      '      <line x1="301" y1="34" x2="301" y2="228"/>',
      '      <line x1="406" y1="34" x2="406" y2="228"/>',
      '      <line x1="511" y1="34" x2="511" y2="228"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" text-anchor="end">',
      '      <text x="186" y="55">수압 변화</text>',
      '      <text x="186" y="93">야간 유량</text>',
      '      <text x="186" y="131">관 나이</text>',
      '      <text x="186" y="169">토양 습도</text>',
      '      <text x="186" y="207">기온</text>',
      "    </g>",
      "    <g>",
      '      <rect x="196" y="42" width="380" height="20" fill="#d92d32"/>',
      '      <rect x="196" y="80" width="306" height="20" fill="#52525b"/>',
      '      <rect x="196" y="118" width="195" height="20" fill="#52525b"/>',
      '      <rect x="196" y="156" width="111" height="20" fill="#a1a1aa"/>',
      '      <rect x="196" y="194" width="56" height="20" fill="#a1a1aa"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" font-weight="600">',
      '      <text x="584" y="56">41</text>',
      '      <text x="510" y="94">33</text>',
      '      <text x="399" y="132">21</text>',
      '      <text x="315" y="170">12</text>',
      '      <text x="260" y="208">6</text>',
      "    </g>",
      "  </svg>",
      "  <figcaption>값은 12 run 평균의 절대값을 100 으로 둔 몫입니다. 수압 변화만 색을 달리한 것은 이 특성이 나머지를 크게 앞서기 때문입니다.</figcaption>",
      "</figure>",

      '<figure id="v2">',
      "  <h2>그림 2. 도로 구간별 누수 기여</h2>",
      '  <p class="sub">R-07 38 · R-03 27 · R-11 19 · R-01 9 (상위 4구간, %)</p>',
      '  <svg viewBox="0 0 640 240" role="img" aria-label="도로 구간별 누수 기여 가로 막대 차트. R-07 38, R-03 27, R-11 19, R-01 9.">',
      '    <g stroke="#e4e4e7">',
      '      <line x1="196" y1="34" x2="196" y2="218"/>',
      '      <line x1="301" y1="34" x2="301" y2="218"/>',
      '      <line x1="406" y1="34" x2="406" y2="218"/>',
      '      <line x1="511" y1="34" x2="511" y2="218"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" text-anchor="end">',
      '      <text x="186" y="59">R-07</text>',
      '      <text x="186" y="101">R-03</text>',
      '      <text x="186" y="143">R-11</text>',
      '      <text x="186" y="185">R-01</text>',
      "    </g>",
      "    <g>",
      '      <rect x="196" y="44" width="380" height="22" fill="#d92d32"/>',
      '      <rect x="196" y="86" width="270" height="22" fill="#52525b"/>',
      '      <rect x="196" y="128" width="190" height="22" fill="#52525b"/>',
      '      <rect x="196" y="170" width="90" height="22" fill="#a1a1aa"/>',
      "    </g>",
      '    <g fill="#18181b" font-size="11.5" font-weight="600">',
      '      <text x="584" y="59">38</text>',
      '      <text x="474" y="101">27</text>',
      '      <text x="394" y="143">19</text>',
      '      <text x="294" y="185">9</text>',
      "    </g>",
      "  </svg>",
      "  <figcaption>R-07 은 표본이 가장 많은 구간이 아닙니다. 표본 수와 기여를 나눠 보면 R-07 의 단위 표본당 기여가 가장 큽니다. 그 이유는 아직 설명하지 못했습니다.</figcaption>",
      "</figure>"
    ].join("\n"),
    "인라인 SVG 2개 · 외부 요청 0건 · CDN 없음 · T-188 Executor, 17:30"
  );

  // ---------------------------------------------------------------- csv and small docs
  const COMPANIES_CSV = [
    "업체,국가,층,제품,공개 시연,손 자유도,비고",
    "Tesla,미국,완성 로봇,Optimus,22,22,자체 두뇌 · Dojo",
    "Figure,미국,완성 로봇,Figure 02,18,16,자체 모델 Helix",
    "Agility Robotics,미국,완성 로봇,Digit,30,4,물류 창고 시연이 대부분",
    "1X,노르웨이,완성 로봇,NEO Gamma,9,10,가정 시험을 먼저 시작",
    "Unitree,중국,완성 로봇,G1,26,6,연구용 · 낮은 가격",
    "UBTech,중국,완성 로봇,Walker S1,14,12,공장 라인 시험",
    "Boston Dynamics,미국,완성 로봇,Atlas (전동),8,,두뇌 비공개",
    "Apptronik,미국,완성 로봇,Apollo,11,8,NVIDIA 칩 + 자체 학습",
    "Neura Robotics,독일,완성 로봇,4NE-1,6,7,외부 모델 임차",
    "Agile Robots,독일,완성 로봇,Diana,5,6,외부 모델 임차",
    "Harmonic Drive,일본,부품,하모닉 감속기,,,납기 26주",
    "Nabtesco,일본,부품,RV 감속기,,,산업용 쪽이 큼",
    "Maxon,스위스,부품,액추에이터 모터,,,소형 모터",
    "ATI,미국,부품,힘·촉각 센서,,,손끝 센서",
    "Samsung SDI,한국,부품,배터리 셀,,,2–3시간",
    "NVIDIA,미국,두뇌,GR00T · Jetson Thor,,,칩·파운데이션 모델",
    "Google DeepMind,영국,두뇌,Gemini Robotics,,,모델만",
    "Physical Intelligence,미국,두뇌,π0,,,모델만"
  ].join("\n");

  const SOURCES_CSV = [
    "id,유형,제목,연도,쓴 곳",
    "T-202-01,영상,Tesla AI Day — Optimus 데모,2022,1장 · 2장",
    "T-202-02,영상,Tesla AI Day 2 — Optimus Gen 2,2024,2장",
    "T-202-03,발표,Optimus Gen 3 공개,2026,1장 · 2장",
    "T-202-04,서한,Tesla 4Q 주주 서한,2025,1장",
    "T-202-05,발표,Figure — BMW Spartanburg 투입,2025,2장",
    "T-202-06,발표,Agility — GXO 물류 시연,2025,2장",
    "T-202-07,영상,Unitree G1 가격 공개,2024,2장 · 4장",
    "T-202-08,특허,USPTO 11,254,xxx — 손가락 액추에이터,2024,4장",
    "T-202-09,특허,USPTO 11,301,xxx — 일체형 관절,2025,4장",
    "T-202-10,발표,NVIDIA GR00T N1,2025,5장",
    "T-202-11,논문,π0: Vision-Language-Action Flow,2024,5장",
    "T-202-12,규정,EU AI Act 고위험 조항 적용 일정,2026,6장"
  ].join("\n");

  const SUMMARY_MD = [
    "# 휴머노이드 기사 요약 3건",
    "",
    "> T-190 · 2026-11-27 · 링크 3개, 기사마다 다섯 줄",
    "",
    "## 1. Figure — BMW 공장에서 6개월",
    "",
    "- Figure 02 가 BMW 스파턴버그 공장에서 부품 운반을 맡았습니다.",
    "- 하루 8시간, 주 5일, 사람과 같은 라인에서 일했습니다.",
    "- 사람이 개입한 횟수는 첫 달 41건에서 여섯째 달 7건으로 줄었습니다.",
    "- 손 자유도는 16, 손끝 힘은 25 N 입니다.",
    "- 회사는 연말까지 100대를 더 만들겠다고 밝혔습니다.",
    "",
    "## 2. Agility — 창고 야간 근무",
    "",
    "- Digit 이 물류 창고에서 야간 교대조를 도맡은 사례입니다.",
    "- 한 번 충전으로 3시간 40분을 일하고, 충전 자리로 스스로 걸어갑니다.",
    "- 손 자유도는 4입니다. 상자를 집고 놓는 동작만 합니다.",
    "- 사람 한 명이 로봇 네 대를 감독합니다.",
    "- 회사는 “야간 인력 부족이 판매 이유”라고 말했습니다.",
    "",
    "## 3. Unitree — 1만 6천 달러",
    "",
    "- G1 을 1만 6천 달러에 판매한다고 밝혔습니다.",
    "- 연구실이 사서 논문을 쓰는 것이 주요 수요입니다.",
    "- 손 자유도는 6이고, 손은 옵션입니다.",
    "- 배터리는 2시간입니다.",
    "- 회사는 가정용이 아니라 연구용이라고 선을 그었습니다."
  ].join("\n");

  const CHANGELOG_MD = [
    "# 변경 기록",
    "",
    "## Unreleased",
    "",
    "- 업로드: 실패한 part 를 최대 3회까지 다시 보냅니다. 기다리는 시간은 200 ms 에서 시작해 두 배씩 늘어납니다 (`packages/host/src/upload/retry.ts`)",
    "- 업로드: 4xx 응답은 다시 보내지 않습니다. 같은 요청을 다시 보내도 같은 답이 오기 때문입니다.",
    "- 테스트: part 3 만 실패시키는 가짜 S3 를 추가했습니다 (`test/fake-s3.ts`).",
    "- 테스트: 재시도 횟수와 마지막 part 이름을 확인합니다 (`test/upload.retry.test.ts`).",
    "",
    "## 0.9.2 — 2026-11-14",
    "",
    "- 업로드: 동시에 3개 part 를 보냅니다.",
    "- 업로드: 8 MB 가 넘는 part 를 거절합니다.",
    "",
    "## 0.9.1 — 2026-11-03",
    "",
    "- 첫 배포."
  ].join("\n");

  // ---------------------------------------------------------------- registry
  // Versions per path, oldest first. `from` is minutes since 00:00 today (negative = earlier day).
  const FILES = {
    "T-201": {
      "CHANGELOG.md": [{ from: H(11, 40), text: CHANGELOG_MD }]
    },
    "T-188": {
      "reports/visual.html": [{ from: Y(17, 30), text: VISUAL_HTML }]
    },
    "T-190": {
      "summary.md": [{ from: Y(20, 25, 3), text: SUMMARY_MD }]
    },
    "T-203": {
      "robotics-structure.md": [
        { from: H(15, 20), text: LONG_MD },
        { from: H(16, 30), text: SHORT_MD }
      ],
      "robotics-structure.html": [{ from: H(15, 20), text: REPORT_HTML }],
      "charts.html": [{ from: H(16, 30), text: CHARTS_HTML }],
      "companies.csv": [{ from: H(10, 20), text: COMPANIES_CSV }],
      "sources.csv": [{ from: H(13, 40), text: SOURCES_CSV }]
    },
    "T-204": {
      "reports/road-leak-flow.html": [{ from: H(17, 40), text: FLOW_HTML }]
    }
  };

  window.PV12Files = {
    get: get,
    list: list,
    md: md,
    mdView: mdView,
    htmlView: htmlView
  };
})();
