import axios from "axios";
import { gistBackendUrl as baseUrl } from "../config";
import { isHosted } from "../host/hosted";

// Hosted boards never share through the public gist backend.
function refuseHosted() {
  if (isHosted()) throw new Error("gists are disabled in hosted boards");
}

export const SHARE_FILENAME = "share.json";
export const VERSION_FILENAME = "versionned.json";

const description = "drawDB diagram";

export async function create(filename, content) {  refuseHosted();

  const res = await axios.post(`${baseUrl}/gists`, {
    public: false,
    filename,
    description,
    content,
  });

  return res.data.data.id;
}

export async function patch(gistId, filename, content) {  refuseHosted();

  const { data } = await axios.patch(`${baseUrl}/gists/${gistId}`, {
    filename,
    content,
  });

  return data.deleted;
}

export async function del(gistId) {  refuseHosted();

  await axios.delete(`${baseUrl}/gists/${gistId}`);
}

export async function get(gistId) {  refuseHosted();

  const res = await axios.get(`${baseUrl}/gists/${gistId}`);

  return res.data;
}

export async function getCommits(gistId, perPage = 20, page = 1) {  refuseHosted();

  const res = await axios.get(`${baseUrl}/gists/${gistId}/commits`, {
    params: {
      per_page: perPage,
      page,
    },
  });

  return res.data;
}

export async function getVersion(gistId, sha) {  refuseHosted();

  const res = await axios.get(`${baseUrl}/gists/${gistId}/${sha}`);

  return res.data;
}

export async function getCommitsWithFile(
  gistId,
  file,
  limit = 10,
  cursor = null,
) {  refuseHosted();

  const res = await axios.get(
    `${baseUrl}/gists/${gistId}/file-versions/${file}`,
    {
      params: {
        limit,
        cursor,
      },
    },
  );

  return res.data;
}

export async function compare(gistId, file, versionA, versionB) {  refuseHosted();

  const res = await axios.get(
    `${baseUrl}/gists/${gistId}/file/${file}/compare/${versionA}/${versionB}`,
  );

  return res.data;
}
