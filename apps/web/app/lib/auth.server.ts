// DEMO auth — clearly labelled "Demo — no real accounts" in the UI.
// Users live in ./data/users.json (same data dir as the memory store).
// Passwords are stored as SHA-256(salt + ":" + password) + per-user salt.
// NEVER plaintext. Sessions use a signed cookie via Remix session storage.
// The session secret comes from SESSION_SECRET; if unset, an ephemeral
// random secret is generated per process (sessions won't survive restarts)
// — no secret is hardcoded in this repo.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createCookieSessionStorage,
  redirect,
  type Session,
} from "@remix-run/node";
import { dataDir } from "./engine.server";

export interface DemoUser {
  id: string;
  name: string;
  email: string;
  salt: string;
  hash: string;
  createdAt: string;
}

const USERS_FILE = () => join(dataDir(), "users.json");

const secret =
  process.env.SESSION_SECRET ??
  (() => {
    const s = randomBytes(32).toString("hex");
    console.warn(
      "[muse-memory] SESSION_SECRET not set — using an ephemeral secret; demo sessions will not survive a restart.",
    );
    return s;
  })();

const sessionStorage = createCookieSessionStorage({
  cookie: {
    name: "muse-memory-session",
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secrets: [secret],
    secure: process.env.NODE_ENV === "production",
  },
});

export function hashPassword(password: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${password}`).digest("hex");
}

async function loadUsers(): Promise<DemoUser[]> {
  try {
    const raw = await readFile(USERS_FILE(), "utf-8");
    const parsed = JSON.parse(raw) as { users?: DemoUser[] };
    return Array.isArray(parsed.users) ? parsed.users : [];
  } catch {
    return [];
  }
}

async function saveUsers(users: DemoUser[]): Promise<void> {
  await mkdir(dataDir(), { recursive: true });
  await writeFile(
    USERS_FILE(),
    JSON.stringify({ users }, null, 2),
    "utf-8",
  );
}

export async function createUser(
  name: string,
  email: string,
  password: string,
): Promise<{ user?: DemoUser; error?: string }> {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    return { error: "Enter a valid email address." };
  }
  if (password.length < 8) {
    return { error: "Password must be at least 8 characters." };
  }
  const users = await loadUsers();
  if (users.some((u) => u.email === normalized)) {
    return { error: "That email already has a demo account — try logging in." };
  }
  const salt = randomBytes(16).toString("hex");
  const user: DemoUser = {
    id: `user_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    name: name.trim() || normalized.split("@")[0],
    email: normalized,
    salt,
    hash: hashPassword(password, salt),
    createdAt: new Date().toISOString(),
  };
  users.push(user);
  await saveUsers(users);
  return { user };
}

export async function verifyUser(
  email: string,
  password: string,
): Promise<DemoUser | null> {
  const normalized = email.trim().toLowerCase();
  const users = await loadUsers();
  const user = users.find((u) => u.email === normalized);
  if (!user) return null;
  if (hashPassword(password, user.salt) !== user.hash) return null;
  return user;
}

export async function createUserSession(userId: string): Promise<string> {
  const session = await sessionStorage.getSession();
  session.set("userId", userId);
  return sessionStorage.commitSession(session);
}

export async function getSession(request: Request): Promise<Session> {
  return sessionStorage.getSession(request.headers.get("Cookie"));
}

export async function getUser(request: Request): Promise<DemoUser | null> {
  const session = await getSession(request);
  const userId = session.get("userId");
  if (typeof userId !== "string") return null;
  const users = await loadUsers();
  return users.find((u) => u.id === userId) ?? null;
}

export async function requireUser(request: Request): Promise<DemoUser> {
  const user = await getUser(request);
  if (!user) {
    throw redirect("/login");
  }
  return user;
}

export async function destroySession(request: Request): Promise<string> {
  const session = await getSession(request);
  return sessionStorage.destroySession(session);
}
