import assert from "node:assert/strict";
import test from "node:test";
import {
  detectNcmPlaylistIntent,
  handleNcmPlaylistIntent,
} from "./ncm-playlist-intent.js";
import type { NcmService, PlaylistSummary, SongSearchResult } from "./ncm.service.js";
import type { Playlist, PlaylistService } from "./playlist.service.js";

const summaries: PlaylistSummary[] = [
  {
    id: "101",
    name: "工作专注",
    coverUrl: "",
    trackCount: 2,
    creator: "tester",
    description: "coding",
  },
  {
    id: "102",
    name: "晚间散步",
    coverUrl: "",
    trackCount: 1,
    creator: "tester",
    description: "walking",
  },
];

const tracks: SongSearchResult[] = [
  { id: "1", title: "Song A", artist: "Artist A", album: "A", coverUrl: "", durationMs: 1 },
  { id: "2", title: "Song B", artist: "Artist B", album: "B", coverUrl: "", durationMs: 2 },
];

function mockNcm(): NcmService {
  return {
    search: async () => [],
    getSongDetail: async () => null,
    getSongUrl: async () => ({ url: null, br: 128 }),
    getLyric: async () => ({ lrc: "" }),
    getPlaylistDetail: async (id) => id === "101" ? tracks : [],
    getUserPlaylists: async () => summaries,
    recommend: async () => [],
    setCredentials: () => {},
    getAuthStatus: async () => ({ authenticated: true }),
  };
}

function mockLocalPlaylists(): PlaylistService {
  const playlists: Playlist[] = [];
  return {
    list: () => playlists,
    get: (id) => playlists.find((playlist) => playlist.id === id),
    create: (data) => {
      const now = new Date().toISOString();
      const playlist: Playlist = {
        id: `local-${playlists.length + 1}`,
        name: data.name,
        description: data.description ?? "",
        items: data.items,
        createdAt: now,
        updatedAt: now,
      };
      playlists.push(playlist);
      return playlist;
    },
    update: (id, data) => {
      const playlist = playlists.find((item) => item.id === id);
      if (!playlist) return undefined;
      if (data.name !== undefined) playlist.name = data.name;
      if (data.description !== undefined) playlist.description = data.description;
      if (data.items !== undefined) playlist.items = data.items;
      return playlist;
    },
    delete: () => false,
  } as PlaylistService;
}

test("detects account playlist queries before ordinary music search", () => {
  assert.deepEqual(detectNcmPlaylistIntent("查找我的歌单"), { action: "list" });
  assert.deepEqual(detectNcmPlaylistIntent("导入我的网易云的歌单"), { action: "list" });
  assert.equal(detectNcmPlaylistIntent("来一首周杰伦的歌"), null);
});

test("detects an explicit playlist import name", () => {
  assert.deepEqual(
    detectNcmPlaylistIntent("导入网易云歌单《工作专注》"),
    { action: "import", name: "工作专注" },
  );
});

test("returns real account playlists without invoking an LLM", async () => {
  const result = await handleNcmPlaylistIntent(
    { action: "list" },
    mockNcm(),
    mockLocalPlaylists(),
  );
  assert.equal(result.type, "playlist_list");
  assert.match(result.message, /工作专注（2 首）/);
  assert.match(result.message, /晚间散步（1 首）/);
});

test("imports a named playlist idempotently into Claudio local playlists", async () => {
  const local = mockLocalPlaylists();
  const first = await handleNcmPlaylistIntent(
    { action: "import", name: "工作专注" },
    mockNcm(),
    local,
  );
  const second = await handleNcmPlaylistIntent(
    { action: "import", name: "工作专注" },
    mockNcm(),
    local,
  );

  assert.equal(first.type, "playlist_import");
  assert.match(first.message, /已导入/);
  assert.match(second.message, /已更新/);
  assert.equal(local.list().length, 1);
  assert.equal(local.list()[0]?.items.length, 2);
  assert.doesNotMatch(JSON.stringify(first), /MUSIC_U|cookie/i);
});
