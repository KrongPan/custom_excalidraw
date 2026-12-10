import { APP_URL, USERS } from "./runtime.mjs";

/**
 * A tiny HTTP client that acts as one user through the app's trusted-proxy
 * identity headers. The browser uses a per-user proxy instead; specs use this
 * client to seed fixtures and check what the server actually stored.
 */
export class Session {
  constructor(baseUrl = APP_URL, user = USERS.alice) {
    this.baseUrl = baseUrl;
    this.user = user;
  }

  headers(extra = {}) {
    return {
      "x-user-id": this.user.id,
      "x-user-name": this.user.name,
      "x-user-email": this.user.email,
      ...(this.user.roles?.length ? { "x-user-roles": this.user.roles.join(",") } : {}),
      ...extra,
    };
  }

  async request(path, { method = "GET", body, headers = {}, redirect = "manual" } = {}) {
    return fetch(new URL(path, this.baseUrl), {
      method,
      redirect,
      headers: {
        origin: this.baseUrl,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...this.headers(headers),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async json(path, options) {
    const response = await this.request(path, options);
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) throw new Error(`${options?.method || "GET"} ${path} → ${response.status}: ${text}`);
    return data;
  }

  async me() {
    return this.json("/api/me");
  }

  async rooms() {
    return (await this.json("/api/rooms")).rooms;
  }

  async board(id) {
    return this.json(`/api/boards/${id}`);
  }

  async createBoard({ name, roomId } = {}) {
    return this.json("/api/boards", {
      method: "POST",
      body: { ...(name ? { name } : {}), ...(roomId ? { roomId } : {}) },
    });
  }

  async renameBoard(id, title) {
    return this.json(`/api/boards/${id}/meta`, { method: "PATCH", body: { title } });
  }

  async createRoom({ name, color = "blue" }) {
    const created = await this.json("/api/rooms", { method: "POST", body: { name, color } });
    if (!created.room) throw new Error(`room create failed: ${JSON.stringify(created)}`);
    return created.room;
  }

  async saveScene(id, scene, epoch = 0) {
    return this.json(`/api/boards/${id}`, {
      method: "PUT",
      body: scene,
      headers: { "x-board-epoch": String(epoch) },
    });
  }
}
