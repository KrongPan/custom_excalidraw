import { APP_URL, USERS, identityHeaders } from "./env.mjs";

export class Api {
  constructor(request, { baseUrl = APP_URL, user = USERS.alice } = {}) {
    this.request = request;
    this.baseUrl = baseUrl;
    this.user = user;
  }

  async call(path, { method = "GET", body, headers = {}, redirect = "manual" } = {}) {
    const response = await this.request.fetch(path, {
      method,
      data: body,
      headers: { origin: this.baseUrl, ...identityHeaders(this.user), ...headers },
      failOnStatusCode: false,
      maxRedirects: redirect === "manual" ? 0 : 20,
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status(), ok: response.ok(), headers: response.headers(), data };
  }

  async json(path, options) {
    const result = await this.call(path, options);
    if (!result.ok) throw new Error(`${options?.method || "GET"} ${path} → ${result.status}: ${JSON.stringify(result.data)}`);
    return result.data;
  }

  async me() {
    return (await this.call("/api/me")).data;
  }

  async rooms() {
    return (await this.json("/api/rooms")).rooms;
  }

  async board(id) {
    return this.json(`/api/boards/${encodeURIComponent(id)}`);
  }

  async createBoard({ name, roomId } = {}) {
    return this.json("/api/boards", { method: "POST", body: { ...(name ? { name } : {}), ...(roomId ? { roomId } : {}) } });
  }

  async renameBoard(id, title) {
    return this.json(`/api/boards/${encodeURIComponent(id)}/meta`, { method: "PATCH", body: { title } });
  }

  async createRoom({ name, color = "blue" } = {}) {
    const result = await this.json("/api/rooms", { method: "POST", body: { name, color } });
    return result.room || result;
  }

  async saveScene(id, scene, epoch = 0) {
    return this.json(`/api/boards/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: scene,
      headers: { "x-board-epoch": String(epoch) },
    });
  }

  async statuses(roomId) {
    return this.json(`/api/rooms/${encodeURIComponent(roomId)}/statuses`);
  }

  async createStatus(roomId, { name, color = "slate" }) {
    return (await this.json(`/api/rooms/${encodeURIComponent(roomId)}/statuses`, { method: "POST", body: { name, color } })).status;
  }

  async updateStatus(roomId, statusId, patch) {
    return (await this.json(`/api/rooms/${encodeURIComponent(roomId)}/statuses/${encodeURIComponent(statusId)}`, { method: "PATCH", body: patch })).status;
  }

  async deleteStatus(roomId, statusId, moveTo) {
    return this.json(`/api/rooms/${encodeURIComponent(roomId)}/statuses/${encodeURIComponent(statusId)}`, {
      method: "DELETE",
      body: moveTo ? { moveTo } : {},
    });
  }

  async setBoardStatus(boardId, statusId) {
    return this.json(`/api/boards/${encodeURIComponent(boardId)}/status`, { method: "PUT", body: { statusId } });
  }

  async tags(roomId) {
    return (await this.json(`/api/rooms/${encodeURIComponent(roomId)}/tags`)).tags;
  }

  async createTag(roomId, { name, color = "violet" }) {
    return (await this.json(`/api/rooms/${encodeURIComponent(roomId)}/tags`, { method: "POST", body: { name, color } })).tag;
  }

  async updateTag(roomId, tagId, patch) {
    return (await this.json(`/api/rooms/${encodeURIComponent(roomId)}/tags/${encodeURIComponent(tagId)}`, { method: "PATCH", body: patch })).tag;
  }

  async deleteTag(roomId, tagId) {
    return this.json(`/api/rooms/${encodeURIComponent(roomId)}/tags/${encodeURIComponent(tagId)}`, { method: "DELETE" });
  }

  async boardTags(boardId) {
    return (await this.json(`/api/boards/${encodeURIComponent(boardId)}/tags`)).tags;
  }

  async addBoardTag(boardId, tagId) {
    return (await this.json(`/api/boards/${encodeURIComponent(boardId)}/tags`, { method: "POST", body: { tagId } })).tags;
  }

  async removeBoardTag(boardId, tagId) {
    return (await this.json(`/api/boards/${encodeURIComponent(boardId)}/tags/${encodeURIComponent(tagId)}`, { method: "DELETE" })).tags;
  }
}
