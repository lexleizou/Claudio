import type { NcmService, PlaylistSummary, SongSearchResult } from "./ncm.service.js";
import type { PlaylistService, PlaylistItem } from "./playlist.service.js";

export type NcmPlaylistIntent =
  | { action: "list" }
  | { action: "import"; name: string };

export interface NcmPlaylistIntentResponse {
  type: "playlist_list" | "playlist_import";
  message: string;
  playlists?: PlaylistSummary[];
  playlistId?: string;
  trackCount?: number;
}

function normalize(text: string): string {
  return text.trim().replace(/[，。！？,.!?]/g, "").replace(/\s+/g, "").toLowerCase();
}

function cleanPlaylistName(value: string): string {
  return value
    .trim()
    .replace(/^[《「『“\"']+|[》」』”\"']+$/g, "")
    .replace(/歌单$/, "")
    .trim();
}

function isGenericPlaylistName(value: string): boolean {
  return /^(?:我(?:的)?|网易云(?:音乐)?(?:的)?|我(?:的)?网易云(?:音乐)?(?:的)?|全部|所有|全部的|所有的)*$/.test(
    normalize(value),
  );
}

export function detectNcmPlaylistIntent(text: string): NcmPlaylistIntent | null {
  const compact = normalize(text);
  if (!compact.includes("歌单")) return null;

  const importPatterns = [
    /^导入(?:我的)?(?:网易云(?:音乐)?)?(?:的)?歌单(.+)$/i,
    /^导入(.+?)(?:到claudio)?$/i,
    /^把(.+?)歌单导入(?:到claudio)?$/i,
  ];
  for (const pattern of importPatterns) {
    const match = text.trim().match(pattern);
    const name = match?.[1] ? cleanPlaylistName(match[1]) : "";
    if (name && !isGenericPlaylistName(name)) return { action: "import", name };
  }

  if (
    /(?:我的|网易云|账号).{0,8}歌单/.test(compact) ||
    /歌单.{0,8}(?:列表|有哪些)/.test(compact) ||
    /^(?:查找|找|查看|看|显示|列出|打开|导入)?(?:一下)?歌单$/.test(compact)
  ) {
    return { action: "list" };
  }

  return null;
}

function playlistListMessage(playlists: PlaylistSummary[]): string {
  if (playlists.length === 0) {
    return "当前没有读取到网易云歌单。请先在设置页登录网易云音乐，或确认账号中已有歌单。";
  }
  const lines = playlists.map(
    (playlist, index) => `${index + 1}. ${playlist.name}（${playlist.trackCount} 首）`,
  );
  return `已读取到 ${playlists.length} 个网易云歌单：\n${lines.join("\n")}\n告诉我“导入歌单名”，即可保存到 Claudio 本地歌单。`;
}

function matchPlaylist(playlists: PlaylistSummary[], requestedName: string): PlaylistSummary | undefined {
  const target = normalize(cleanPlaylistName(requestedName));
  const exact = playlists.find((playlist) => normalize(playlist.name) === target);
  if (exact) return exact;
  const partial = playlists.filter((playlist) => normalize(playlist.name).includes(target));
  return partial.length === 1 ? partial[0] : undefined;
}

function toLocalItems(sourcePlaylistId: string, tracks: SongSearchResult[]): PlaylistItem[] {
  return tracks.map((track, index) => ({
    id: `ncm_${sourcePlaylistId}_${track.id}_${index}`,
    type: "song",
    songId: track.id,
    title: track.title,
    artist: track.artist,
    coverUrl: track.coverUrl,
    audioUrl: `/api/audio?id=${encodeURIComponent(track.id)}&title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist)}`,
  }));
}

export async function handleNcmPlaylistIntent(
  intent: NcmPlaylistIntent,
  ncm: NcmService,
  localPlaylists: PlaylistService,
): Promise<NcmPlaylistIntentResponse> {
  const playlists = await ncm.getUserPlaylists();
  if (intent.action === "list") {
    return {
      type: "playlist_list",
      message: playlistListMessage(playlists),
      playlists,
    };
  }

  const source = matchPlaylist(playlists, intent.name);
  if (!source) {
    const suffix = playlists.length > 0 ? `\n${playlistListMessage(playlists)}` : "";
    return {
      type: "playlist_list",
      message: `没有找到唯一匹配“${intent.name}”的网易云歌单。${suffix}`,
      playlists,
    };
  }

  const tracks = await ncm.getPlaylistDetail(source.id);
  if (tracks.length === 0) {
    return {
      type: "playlist_import",
      message: `找到了“${source.name}”，但暂时没有读取到可导入的歌曲。`,
      trackCount: 0,
    };
  }

  const marker = `[ncm:${source.id}]`;
  const description = `${source.description ? `${source.description}\n` : ""}从网易云音乐导入 ${marker}`;
  const items = toLocalItems(source.id, tracks);
  const existing = localPlaylists.list().find((playlist) => playlist.description.includes(marker));
  const imported = existing
    ? localPlaylists.update(existing.id, { name: source.name, description, items })!
    : localPlaylists.create({ name: source.name, description, items });

  return {
    type: "playlist_import",
    message: `${existing ? "已更新" : "已导入"}网易云歌单“${source.name}”，共 ${tracks.length} 首，已保存到 Claudio 本地歌单。`,
    playlistId: imported.id,
    trackCount: tracks.length,
  };
}
