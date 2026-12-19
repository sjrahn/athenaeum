import { expect, test } from "bun:test";
import { intrinsicsOf, intrinsicsOfSource } from "@ath/engine/formats/index.ts";
import { mboxMembers } from "@ath/engine/formats/mail/mbox.ts";
import { mboxMemberTo, mboxOf } from "@ath/engine/formats/mail/window.ts";
import { bytesSource, oneBuffer } from "@ath/kit/fs.ts";

test("mailbox file and buffer projections agree across CRLF, escaped From, windows and empty messages", async () => {
  const nl = "\r\n";
  const start = "From envelope\r\nMessage-ID: <first@example.invalid>\r\n\r\n";
  const b = Buffer.from(
    start +
      "x".repeat(256 * 1024 - start.length - 4) +
      nl +
      ">From escaped\r\n>>From nested\r\nFrom body\r\n\r\nFrom two\n\nFrom three\nMessage-ID: <last@example.invalid>\n\n>From no-newline",
  );
  const src = bytesSource(b);
  const members = await mboxMembers(b);
  expect(members.length).toBe(3);
  expect((await intrinsicsOfSource(src, "application/mbox"))?.value).toEqual((await intrinsicsOf(b, "application/mbox")).value);
  for (const m of members) {
    const chunks: Buffer[] = [];
    expect(mboxMemberTo(src, m.path, (c) => chunks.push(Buffer.from(c)))).toBe(true);
    expect(Buffer.concat(chunks).equals(m.bytes)).toBe(true);
  }
  for (const p of ["0", "02", "f", "4", "-1"]) expect(mboxMemberTo(src, p, () => {})).toBe(false);
});
test("oversize mailbox and message resolve by ordinal using bounded windows", async () => {
  const start = "From first\n\n";
  const content = Buffer.from(`${">".repeat(512 * 1024)}From title\n${"a".repeat(1024 * 1024)}\n\n`);
  const file = Buffer.concat([Buffer.from(start), content, Buffer.from("From last")]);
  const src = {
    size: file.length,
    read(at: number, n: number) {
      expect(n).toBeLessThanOrEqual(256 * 1024);
      return file.subarray(at, at + n);
    },
  };
  const old = oneBuffer.most;
  try {
    oneBuffer.most = 1000;
    const entries = (await mboxOf(src)).constituents!;
    expect(entries.length).toBe(2);
    expect(() => entries[0]!.read()).toThrow("too large");
    expect(entries[1]!.read().length).toBe(0);
    const out: Buffer[] = [];
    expect(mboxMemberTo(src, "1", (chunk) => out.push(Buffer.from(chunk)))).toBe(true);
    expect(Buffer.concat(out).equals(Buffer.concat([Buffer.from("\n"), content.subarray(1, -1)]))).toBe(true);
  } finally {
    oneBuffer.most = old;
  }
});

test("independent concurrent mailbox scans retain each member's digest, including repeats", async () => {
  const inputs = Array.from({ length: 5 }, (_, job) =>
    Buffer.from(
      Array.from(
        { length: 64 },
        (_, i) =>
          `From sender\nMessage-ID: <${job}-${i % 15}@example.invalid>\n\n${"word ".repeat((1 + (i % 15)) * 50)}${job}\n>From quoted\n\n`,
      ).join(""),
    ),
  );
  const windows = await Promise.all(inputs.map(async (b) => (await mboxOf(bytesSource(b))).constituents!.map((x) => x.blake3)));
  for (const [i, b] of inputs.entries()) {
    const expected = (await mboxMembers(b)).map((x) => x.blake3);
    expect(expected).toHaveLength(64);
    expect(windows[i]).toEqual(expected);
    expect(windows[i]![0]).toBe(windows[i]![15]);
  }
  expect(new Set(windows.map((w) => w[0])).size).toBe(inputs.length);
});
