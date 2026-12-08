import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  email: string;
  code: string;
  type: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
};

const state = vi.hoisted(() => ({
  rows: [] as any[],
  clock: 0,
  seq: 0,
  findFirstWheres: [] as any[],
}));

vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    verificationCode: {
      count: async ({ where }: any) =>
        state.rows.filter(
          (r: Row) =>
            r.email === where.email &&
            r.type === where.type &&
            r.createdAt >= where.createdAt.gte
        ).length,
      create: async ({ data }: any) => {
        const row = {
          id: `r${++state.seq}`,
          usedAt: null,
          createdAt: new Date(state.clock),
          ...data,
        };
        state.rows.push(row);
        return row;
      },
      findFirst: async ({ where }: any) => {
        state.findFirstWheres.push(where);
        const hits = state.rows
          .filter(
            (r: Row) =>
              r.email === where.email &&
              r.type === where.type &&
              (where.usedAt === null ? r.usedAt === null : true) &&
              (where.code === undefined || r.code === where.code) &&
              (where.expiresAt?.gt ? r.expiresAt > where.expiresAt.gt : true)
          )
          .sort((a: Row, b: Row) => b.createdAt.getTime() - a.createdAt.getTime());
        return hits[0] ?? null;
      },
      updateMany: async ({ where, data }: any) => {
        const row = state.rows.find(
          (r: Row) => r.id === where.id && r.usedAt === null
        );
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ where, data }: any) => {
        const row = state.rows.find((r: Row) => r.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
  },
}));

import { validateTac } from "@/lib/auth/tac";
import {
  CODE_TYPE,
  CODE_TTL_MS,
  FAIL_TYPE,
  MAX_CODE_REQUESTS,
  MAX_WRONG_ATTEMPTS,
  hashDeletionCode,
  issueDeletionCode,
  verifyDeletionCode,
} from "../codes";

const EMAIL = "Angler@Example.com";
const T0 = Date.parse("2026-12-08T10:00:00.000Z");
const at = (ms: number) => {
  state.clock = ms;
  return new Date(ms);
};

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code });
}

describe("deletion codes", () => {
  beforeEach(() => {
    state.rows.length = 0;
    state.seq = 0;
    state.findFirstWheres.length = 0;
    state.clock = T0;
  });

  it("issues a 6-digit code that expires in 10 minutes", async () => {
    const r = await issueDeletionCode(EMAIL, at(T0));
    expect(r.code).toMatch(/^\d{6}$/);
    expect(r.expiresAt - r.sentAt).toBe(CODE_TTL_MS);
  });

  it("stores only a keyed hash, never the code", async () => {
    const r = await issueDeletionCode(EMAIL, at(T0));
    const row = state.rows[0] as Row;
    expect(row.type).toBe(CODE_TYPE);
    expect(row.email).toBe("angler@example.com");
    expect(row.code).not.toBe(r.code);
    expect(row.code).toBe(hashDeletionCode(EMAIL, r.code));
    expect(JSON.stringify(state.rows)).not.toContain(r.code);
  });

  it("hash is bound to the email", () => {
    expect(hashDeletionCode("a@x.com", "123456")).not.toBe(
      hashDeletionCode("b@x.com", "123456")
    );
  });

  it("accepts the right code once, then rejects reuse", async () => {
    const r = await issueDeletionCode(EMAIL, at(T0));
    await expect(
      verifyDeletionCode(EMAIL, r.code, at(T0 + 1000))
    ).resolves.toBeUndefined();
    await expectCode(
      verifyDeletionCode(EMAIL, r.code, at(T0 + 2000)),
      "CODE_INVALID"
    );
  });

  it("is case-insensitive on the email", async () => {
    const r = await issueDeletionCode("a@x.com", at(T0));
    await expect(
      verifyDeletionCode("A@X.COM", r.code, at(T0 + 1000))
    ).resolves.toBeUndefined();
  });

  it("rejects a wrong code and records the failed attempt", async () => {
    const r = await issueDeletionCode(EMAIL, at(T0));
    const wrong = r.code === "000000" ? "111111" : "000000";
    await expectCode(
      verifyDeletionCode(EMAIL, wrong, at(T0 + 1000)),
      "CODE_INVALID"
    );
    expect(state.rows.filter((x: Row) => x.type === FAIL_TYPE)).toHaveLength(1);
  });

  it("rejects an expired code with CODE_EXPIRED", async () => {
    const r = await issueDeletionCode(EMAIL, at(T0));
    await expectCode(
      verifyDeletionCode(EMAIL, r.code, at(T0 + CODE_TTL_MS + 1)),
      "CODE_EXPIRED"
    );
  });

  it("rejects malformed input without touching the database", async () => {
    await expectCode(verifyDeletionCode(EMAIL, "12345", at(T0)), "CODE_REQUIRED");
    await expectCode(verifyDeletionCode(EMAIL, "abcdef", at(T0)), "CODE_REQUIRED");
    await expectCode(verifyDeletionCode(EMAIL, "", at(T0)), "CODE_REQUIRED");
    expect(state.rows).toHaveLength(0);
  });

  it("limits code requests to 3 per 15 minutes", async () => {
    for (let i = 0; i < MAX_CODE_REQUESTS; i++) {
      await issueDeletionCode(EMAIL, at(T0 + i * 1000));
    }
    await expectCode(issueDeletionCode(EMAIL, at(T0 + 5000)), "RATE_LIMITED");
  });

  it("allows new code requests after the window passes", async () => {
    for (let i = 0; i < MAX_CODE_REQUESTS; i++) {
      await issueDeletionCode(EMAIL, at(T0 + i * 1000));
    }
    await expect(
      issueDeletionCode(EMAIL, at(T0 + 16 * 60 * 1000))
    ).resolves.toBeDefined();
  });

  it("locks out after 5 wrong attempts, even for the right code", async () => {
    const r = await issueDeletionCode(EMAIL, at(T0));
    const wrong = r.code === "000000" ? "111111" : "000000";
    for (let i = 0; i < MAX_WRONG_ATTEMPTS; i++) {
      await expectCode(
        verifyDeletionCode(EMAIL, wrong, at(T0 + (i + 1) * 1000)),
        "CODE_INVALID"
      );
    }
    await expectCode(
      verifyDeletionCode(EMAIL, r.code, at(T0 + 10_000)),
      "RATE_LIMITED"
    );
  });

  it("a newer code replaces the older one", async () => {
    const first = await issueDeletionCode(EMAIL, at(T0));
    const second = await issueDeletionCode(EMAIL, at(T0 + 1000));
    if (first.code !== second.code) {
      await expectCode(
        verifyDeletionCode(EMAIL, first.code, at(T0 + 2000)),
        "CODE_INVALID"
      );
    }
    await expect(
      verifyDeletionCode(EMAIL, second.code, at(T0 + 3000))
    ).resolves.toBeUndefined();
  });

  it("a login TAC code cannot confirm a deletion", async () => {
    state.rows.push({
      id: "tac1",
      email: "angler@example.com",
      code: "654321",
      type: "TAC",
      expiresAt: new Date(T0 + 60_000),
      usedAt: null,
      createdAt: new Date(T0),
    });
    await expectCode(
      verifyDeletionCode(EMAIL, "654321", at(T0 + 1000)),
      "CODE_INVALID"
    );
  });

  it("login (validateTac) only looks at type TAC, so it cannot use a deletion code", async () => {
    await issueDeletionCode(EMAIL, at(T0));
    state.findFirstWheres.length = 0;
    await validateTac("angler@example.com", "123456", T0);
    expect(state.findFirstWheres.length).toBeGreaterThan(0);
    for (const w of state.findFirstWheres) expect(w.type).toBe("TAC");
  });
});
