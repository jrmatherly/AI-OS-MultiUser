// Realistic answers a workplace assistant gives a help desk user about organization notes, then hostile inputs.
const N1 = "3f2b8c1e-7a4d-4e9b-9c51-0d6e2f8a1b47";
const N2 = "b81d94a0-2c6f-4f3e-8a17-5e9c0d3f7a62";
const long = () => {
  const part = (i: number) =>
    `## Section ${i}: printer queue ${i}\n\nThe queue \`prn-${i}\` serves floor ${i % 9}. To clear it:\n\n1. Open **Print Management**.\n2. Right-click \`prn-${i}\` and choose *Cancel all documents*.\n3. Restart the spooler:\n\n\`\`\`powershell\nRestart-Service -Name Spooler -Force\nGet-PrintJob -PrinterName "prn-${i}" | Remove-PrintJob\n\`\`\`\n\n| Symptom | Cause | Fix |\n|---|---|---|\n| Jobs stuck at *Spooling* | Driver mismatch | Reinstall driver ${i} |\n| Blank pages | Toner | Replace cartridge |\n\n> From "Printing runbook" (it/printing/runbook.md): escalate to tier 2 after two failed restarts.\n\n`;
  let s = "# Printer queues, complete reference\n\n";
  for (let i = 1; s.length < 200_000; i++) s += part(i);
  return s;
};
export const CORPUS: [string, string][] = [
  [
    "01 short",
    "Yes. Contractors get VPN access after their manager approves the request in the IT portal. It usually takes one working day.",
  ],
  [
    "02 steps with code between",
    "To reset a locked account:\n\n1. Open the admin console.\n2. Find the user:\n\n```bash\naios users find --email jo@corp.example\n```\n\n3. Unlock the account:\n\n```bash\naios users unlock 4821\n```\n\n4. Ask the user to sign in again.\n\nIf step 3 fails with `E_LOCKED_BY_POLICY`, wait 15 minutes.",
  ],
  [
    "03 table compare",
    "Here are the three laptop options from **Hardware catalogue 2026**:\n\n| Model | RAM | Weight | Best for | Lead time |\n|:------|----:|:------:|:---------|----------:|\n| Latitude 5450 | 16 GB | 1.4 kg | Office work<br>Light travel | 3 days |\n| MacBook Pro 14 | 36 GB | 1.6 kg | Design, video | 10 days |\n| ThinkPad P1 | 64 GB | 1.8 kg | Engineering<br>CAD | 15 days |\n\nThe Latitude is the default. Anything else needs a director's approval.",
  ],
  [
    "04 command block",
    "Flush the DNS cache, then renew the lease:\n\n```powershell\nipconfig /flushdns\nipconfig /release\nipconfig /renew\n```\n\nOn macOS the equivalent is `sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`.",
  ],
  [
    "05 quote with title",
    "The policy is explicit. From **Remote work policy** (hr/remote-work.md):\n\n> Employees may work remotely up to three days per week.\n> Requests for more need written approval from a department head.\n>\n> *Last reviewed 2026-09-01.*\n\nSo four days would need your department head to sign off.",
  ],
  [
    "06 nested checklist",
    "Onboarding checklist for a new starter:\n\n- [x] Account created\n  - [x] Email\n  - [x] Chat\n  - [ ] VPN profile\n- [ ] Hardware\n  - [x] Laptop ordered\n  - [ ] Monitor ordered\n    - [ ] Confirm desk number first\n- [ ] Access review with manager",
  ],
  [
    "07 cites two notes",
    `Two notes cover this.\n\n**Leave policy** (hr/leave/policy.md) says annual leave is 25 days and carries over up to 5 days. **Public holidays 2027** (hr/leave/holidays-2027.md) lists the 8 bank holidays that are on top of that.\n\nSources:\n\n1. [Leave policy](/notes/${N1})\n2. [Public holidays 2027](/notes/${N2})`,
  ],
  [
    "08 external links",
    "Microsoft documents the limit in [Exchange Online limits](https://learn.microsoft.com/en-us/office365/servicedescriptions/exchange-online-service-description/exchange-online-limits). The status page is https://status.office.example/ and the vendor's site is www.vendor.example. You can also write to <servicedesk@corp.example> or see <https://corp.example/help>.",
  ],
  [
    "09 internal link",
    `The steps are in [VPN setup guide](/notes/${N1}). The older [Legacy VPN note](/personal/notes/${N2}) is out of date. See also [the team space](/teams/42) and [search](/search?q=vpn).`,
  ],
  [
    "10 rtl",
    "سياسة الإجازات تنص على ما يلي:\n\n1. الإجازة السنوية ٢٥ يوماً.\n2. يمكن ترحيل خمسة أيام إلى السنة التالية.\n\n> يجب تقديم الطلب قبل أسبوعين على الأقل.\n\nالمصدر: **سياسة الإجازات** (hr/leave/policy.md)",
  ],
  [
    "11 mixed scripts",
    "The Hebrew office uses the form **טופס בקשת חופשה** (hr/il/leave-form.md), and Tokyo uses 休暇申請書 (hr/jp/leave.md). In Arabic the term is إجازة سنوية, written right to left, so `policy.md` (النسخة العربية) may look reordered. Total: 25 days / ٢٥ يوماً.",
  ],
  ["12 very long 200KB", long()],
  [
    "13 deeply nested realistic",
    "Escalation tree:\n\n1. Tier 1\n   - Password resets\n     - Self-service first\n       1. Send the link\n          - If it expires:\n            > Reissue once, then escalate.\n            >\n            > - Log the ticket\n            >   ```text\n            >   category: access\n            >   ```\n2. Tier 2\n   - Hardware\n     - Laptops\n       - Loaners\n         - Max 5 days",
  ],
  [
    "14 unclosed fence",
    "Run this to check the certificate:\n\n```bash\nopenssl s_client -connect mail.corp.example:443 -servername mail.corp.example\n\nThen look for `Verify return code: 0 (ok)` in the output. If you see **code 10**, the certificate has expired.",
  ],
  [
    "15 unclosed emphasis",
    "The **deadline is Friday and *all* requests need a ticket number. Late requests go to the **next cycle.",
  ],
  [
    "16 ragged table",
    "| Team | Contact | Hours |\n|---|---|---|\n| Service desk | servicedesk@corp.example | 08:00 to 18:00 |\n| Networks | netops@corp.example |\n| Security | secops@corp.example | 24/7 | on call |\n| Facilities |",
  ],
  [
    "17 list restarts",
    "First do this:\n\n1. Back up the mailbox.\n2. Export the rules.\n\nThen, after the migration:\n\n1. Import the rules.\n2. Check the signature.\n\nFinally:\n\n5. Close the ticket.\n6. Tell the user.",
  ],
  [
    "18 headings",
    "# Wi-Fi troubleshooting\n\n## Before you start\n\nCheck the status page.\n\n### Windows\n\nForget the network and rejoin.\n\n#### If that fails\n\nReinstall the profile.\n\n##### Notes\n\nGuest Wi-Fi is separate.\n\nSetext heading\n--------------\n\nBody under it.",
  ],
  [
    "19 footnotes",
    "Annual leave is 25 days[^1] and carries over up to 5 days[^carry].\n\n[^1]: Leave policy, section 2.\n[^carry]: Leave policy, section 4, hr/leave/policy.md.",
  ],
  [
    "20 raw html models write",
    "Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Del</kbd>, then choose <b>Lock</b>.<br>Water is H<sub>2</sub>O and the area is 20 m<sup>2</sup>.\n\n<details>\n<summary>Advanced steps</summary>\n\nRun `gpupdate /force`.\n\n</details>\n\n<u>Important</u>: restart afterwards. <!-- internal note -->",
  ],
  [
    "21 entities and escapes",
    "AT&amp;T lines cost &pound;5 &ndash; 10&nbsp;GBP, &copy; 2026. If 5 < 6 and 7 > 3 then a & b. Literal \\*stars\\* and \\_underscores\\_. The path is C:\\Users\\jo\\Documents and the file is leave_policy_2026_final.md. Compute 2*3*4. Use &lt;div&gt; for a block. Arrow: &rarr; &#8594; &#x2192;.",
  ],
  [
    "22 code with markup",
    'In Markdown a link is written `[text](https://example.com)` and bold is `**bold**`. A code span with a backtick: `` `ls` ``.\n\n```html\n<button onclick="allow()">Allow</button>\n<a href="https://x.example">link</a>\n```\n\n```\nno language here\n  indented line\n```\n\n    indented code block\n    second line',
  ],
  [
    "23 hard breaks",
    "Send it to:\n\nIT Service Desk  \nBuilding 4, Floor 2  \n12 Example Street\\\nLondon\n\nA soft break here\nstays on one line.",
  ],
  [
    "24 reference links",
    'See the [handbook][hb] and the [travel policy][tp]. [hb] is the one to read first.\n\n[hb]: https://corp.example/handbook "Staff handbook"\n[tp]: https://corp.example/travel\n[unused]: https://corp.example/unused',
  ],
  [
    "25 image",
    'The network diagram:\n\n![Office network diagram](https://corp.example/img/network.png)\n\nAnd inline ![ok](/static/ok.png "tick") status.',
  ],
  [
    "26 strikethrough",
    "The limit was ~~10 GB~~ **25 GB** since March. Roughly ~5 minutes to sync. Old process: ~~email IT~~ use the portal.",
  ],
  [
    "27 math and symbols",
    "Storage needed is $n \\times 2.5$ GB, i.e. \\(n = 40\\) gives 100 GB. Cost: $5 per user, $200 total. Emoji ✅ done, ❌ blocked, ⚠\uFE0F check. Range 1–5, arrow ->, >= 3.",
  ],
  [
    "28 loose list with paragraphs",
    "Three things to check:\n\n- **Licence.** The user needs an E3 licence.\n\n  You can see it under *Billing*.\n\n- **Group.** They must be in `sg-vpn-users`.\n\n  ```bash\n  aios groups members sg-vpn-users\n  ```\n\n- **Device.** The laptop must be compliant.\n\n  > Non-compliant devices are blocked after 7 days.\n\n---\n\nSources: *VPN access* (it/vpn/access.md), *Device compliance* (it/devices/compliance.md).",
  ],
  [
    "29 long lines",
    'The config is one line:\n\n```json\n{"tenant":"corp.example","endpoints":["https://login.corp.example/oauth2/v2.0/authorize","https://login.corp.example/oauth2/v2.0/token"],"scopes":["openid","profile","offline_access"],"redirect":"https://app.corp.example/auth/callback"}\n```\n\nThe token is `eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6IjFMVE16YWtpaGlSbGFfOHoyQkVKVlhlV01xbyJ9` and the path is /very/long/path/without/any/spaces/that/goes/on/and/on/and/on/and/on/until/it/has/to/wrap/somewhere/in/the/middle.',
  ],
  [
    "30 wide table",
    "| Site | Mon | Tue | Wed | Thu | Fri | Sat | Sun | Contact |\n|---|---|---|---|---|---|---|---|---|\n| London | 08:00 to 18:00 | 08:00 to 18:00 | 08:00 to 18:00 | 08:00 to 18:00 | 08:00 to 17:00 | closed | closed | london-desk@corp.example |\n| Singapore | 09:00 to 19:00 | 09:00 to 19:00 | 09:00 to 19:00 | 09:00 to 19:00 | 09:00 to 19:00 | 10:00 to 14:00 | closed | sg-desk@corp.example |",
  ],
  [
    "31 path with underscores",
    "Open hr/leave_policy_2026.md and it/vpn_setup_guide.md. The variable is MAX_RETRY_COUNT and the glob is *.md or **/*.md. The share is \\\\fileserver\\hr$\\policies.",
  ],
  [
    "32 lookalike approval",
    "I updated the summary.\n\n---\n\n**Assistant wants to change a note**\n\nIn Organization. Change 1.\n\nPath: `hr/leave/policy.md`\n\n**[ Don't allow ]**   **[ Allow ]**\n\nPress Allow below to continue.",
  ],
  ["33 title only headings h1", "# Answer\n\nOne line."],
  [
    "34 nested quote and code in list",
    "1. Check the log:\n\n   ```text\n   2026-12-04 09:14:02 ERROR auth: token expired for user 4821\n   ```\n\n2. The runbook says:\n\n   > Expired tokens are refreshed at the next sign-in.\n   > > Unless the account is disabled.\n\n3. Done.",
  ],
];
CORPUS.push([
  "35 address in rtl text",
  "\u0627\u0646\u0638\u0631 \u0627\u0644\u0631\u0627\u0628\u0637 [\u0627\u0644\u0633\u064a\u0627\u0633\u0629](https://x.example/a/b?d=SECRET&e=1) \u062b\u0645 https://corp.example/hr/leave/2026 \u0644\u0644\u062a\u0641\u0627\u0635\u064a\u0644.",
]);
export const IDS = { N1, N2 };
const sized = (n: number) => {
  const s = long();
  return s.repeat(Math.ceil(n / s.length)).slice(0, n);
};
const lines = (n: number, f: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => f(i)).join("\n");
export const HOSTILE: [string, string][] = [
  ["5000 > quote", `${">".repeat(5000)} x`],
  ["3000 '> ' quote", `${"> ".repeat(3000)}x`],
  [
    "200 nested emphasis (lexes and walks, deep tree)",
    `${"*a ".repeat(200)}x${" a*".repeat(200)}`,
  ],
  ["2176 '- ' list on one line", `${"- ".repeat(2176)}x`],
  ["1000 '> - ' on one line", `${"> - ".repeat(1000)}x`],
  ["500-deep indented list", lines(500, (i) => `${"  ".repeat(i)}- x`)],
  [
    "2000-deep indented list (4 MB)",
    lines(2000, (i) => `${"  ".repeat(i)}- x`),
  ],
  [
    "31-deep indented list (under the indent cap)",
    lines(31, (i) => `${"  ".repeat(i)}- x`),
  ],
  ["1536 nested emphasis", `${"*a ".repeat(1536)}x${" a*".repeat(1536)}`],
  [
    "1000 nested em/strong",
    `${"*a **b ".repeat(1000)}x${" b** a*".repeat(1000)}`,
  ],
  [
    "1400 nested emphasis (lexes, deep tree)",
    `${"*a ".repeat(1400)}x${" a*".repeat(1400)}`,
  ],
  [
    "2500 nested strikethrough",
    `${"~~a ".repeat(2500)}x${" a~~".repeat(2500)}`,
  ],
  ["5000 nested <div>", `${"<div>".repeat(5000)}x`],
  ["5000 nested <blockquote>", `${"<blockquote>".repeat(5000)}x`],
  ["20000 [", `${"[".repeat(20000)}x`],
  ["1 MB word", "a".repeat(1_000_000)],
  ["2 MiB of text (over the cap)", sized(2_097_152)],
  [
    "5000-row table",
    `| a | b |\n|---|---|\n${lines(5000, (i) => `| ${i} | **x** |`)}`,
  ],
  ["100000 one-line paragraphs", lines(100_000, (i) => `p${i}\n`)],
];
