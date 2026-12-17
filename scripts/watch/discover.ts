// Watch feed, step 1: find new Chinese-language YouTube Shorts and add them to the queue.
//
// With the YOUTUBE_API_KEY secret it uses the YouTube Data API (10,000 free units a day):
//   - searches (100 units each) find new videos and, through them, new channels;
//   - every channel whose videos turned out usable has its Shorts listed again every few days
//     (1 unit per 50 videos), which is where most of the feed comes from over time.
// Without a key it falls back to yt-dlp's search, which needs no key but finds fewer videos.
//
// Usage: node scripts/watch/discover.ts [--budget <units>]

import { execFileSync } from 'node:child_process';
import {
  hasHan,
  loadChannels,
  loadFound,
  loadIndex,
  loadQueue,
  loadSeen,
  BEGINNER_QUERIES,
  looksCantonese,
  looksJapaneseOrKorean,
  quotaDay,
  readJson,
  writeJson,
  type Found,
} from './state.ts';

/** A varied mix: everyday life, food, places, humour, people, hobbies, some learning. */
export const QUERIES = [
  '美食', '家常菜', '做饭教程', '街头小吃', '夜市', '吃播', '早餐', '火锅', '奶茶', '烧烤',
  'vlog 日常', '生活vlog', '上班族日常', '大学生日常', '独居生活', '周末vlog', '一人食', '租房',
  '搞笑', '段子', '情景剧', '搞笑配音', '整蛊', '沙雕', '脱口秀', '相声片段',
  '街头采访', '路人采访', '城市探店', '旅行vlog', '北京', '上海', '成都', '重庆', '广州', '西安', '杭州', '长沙', '云南', '新疆',
  '猫咪', '狗狗', '萌宠', '宠物日常',
  '情侣日常', '家庭日常', '爸妈', '奶奶', '小朋友',
  '健身', '跑步', '篮球', '足球', '乒乓球', '舞蹈', '唱歌', '吉他',
  '科技', '手机评测', '开箱', '数码', '编程', '汽车',
  '历史小故事', '成语故事', '冷知识', '科普', '心理学', '读书分享',
  '电影解说', '电视剧片段', '短剧', '综艺片段', '动画',
  '学中文', '汉语口语', '中文听力', '普通话', '中国文化', '传统节日', '书法', '茶',
  '农村生活', '种地', '钓鱼', '露营', '手工', '画画', '化妆', '穿搭', '购物分享', '理财',
];

const API = 'https://www.googleapis.com/youtube/v3';
const KEY = process.env.YOUTUBE_API_KEY ?? '';
/** Units kept back from the 10,000 a day, in case YouTube counts a little differently. */
const DAILY_UNITS = 9500;
/** Stop searching once this many videos are waiting; the channels still get listed. */
const QUEUE_MAX = 4000;
const MAX_SECONDS = 180;
const PYTHON = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
const CHANNEL_EVERY_DAYS = 3;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

// This step's own file: nothing else writes it, so it never conflicts with the subtitle step,
// which may be running on another computer at the same time.
const own = readJson<{ quota: { day: string; used: number }; searches: Record<string, string>; pulled: Record<string, string> }>('state/discover.json', {
  quota: { day: '', used: 0 },
  searches: {},
  pulled: {},
});
const quota = own.quota;
if (quota.day !== quotaDay()) Object.assign(quota, { day: quotaDay(), used: 0 });

/** This run's share of what's left today, assuming a run every 3 hours. */
function runBudget(): number {
  const left = DAILY_UNITS - quota.used;
  const now = new Date();
  const pt = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  const hoursLeft = 24 - pt.getHours() - pt.getMinutes() / 60;
  const runsLeft = Math.max(1, Math.ceil(hoursLeft / 3));
  return Math.max(0, Math.min(left, Number(arg('--budget') ?? Math.ceil(left / runsLeft))));
}

async function api<T>(path: string, params: Record<string, string | number>, cost: number): Promise<T> {
  const url = new URL(`${API}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set('key', KEY);
  quota.used += cost;
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    if (/quotaExceeded|dailyLimitExceeded/.test(body)) quota.used = DAILY_UNITS;
    throw new Error(`${path} ${res.status}: ${body.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

const seconds = (iso: string) => {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : 0;
};

interface VideoResource {
  id: string;
  snippet: { title: string; description: string; channelId: string; channelTitle: string; defaultAudioLanguage?: string; defaultLanguage?: string; liveBroadcastContent?: string };
  contentDetails: { duration: string };
  status: { embeddable: boolean; privacyStatus: string };
  player?: { embedWidth?: string; embedHeight?: string };
}

/** Whether a video looks like a Chinese-language Short that can be embedded. */
function usable(v: VideoResource): boolean {
  const s = v.snippet;
  const lang = (s.defaultAudioLanguage ?? s.defaultLanguage ?? '').toLowerCase();
  const d = seconds(v.contentDetails.duration);
  if (!v.status.embeddable || v.status.privacyStatus !== 'public' || (s.liveBroadcastContent ?? 'none') !== 'none') return false;
  if (d < 5 || d > MAX_SECONDS) return false;
  const w = Number(v.player?.embedWidth ?? 0);
  const h = Number(v.player?.embedHeight ?? 0);
  if (w && h && h <= w) return false; // not vertical: probably a clip of a regular video
  if (looksCantonese(s.title)) return false;
  if (lang) return lang.startsWith('zh') && !/^zh-(hk|yue)/.test(lang);
  return hasHan(s.title) && !looksJapaneseOrKorean(s.title + s.description);
}

async function main() {
  // Read-only here: the subtitle step owns these. New videos go into a new file in state/found/,
  // which the subtitle step adds to the queue (scripts/watch/build.ts).
  const pending = loadFound();
  const queue = [...loadQueue(), ...pending.flatMap((f) => f.queue)];
  const seen = loadSeen();
  const channels = loadChannels();
  for (const f of pending) for (const [id, name] of Object.entries(f.channels)) channels[id] ??= { name, good: 0, bad: 0 };
  const known = new Set([...Object.keys(seen), ...pending.flatMap((f) => Object.keys(f.seen)), ...queue.map((q) => q.id), ...loadIndex().videos.map((v) => v.id)]);
  const searches = own.searches;
  const pulled = own.pulled;
  const newSeen: Record<string, string> = {};
  const newChannels: Record<string, string> = {};
  const found = new Map<string, string>(); // id → where it was found
  const before = queue.length;

  if (KEY) {
    const budget = runBudget();
    const start = quota.used;
    const spent = () => quota.used - start;
    console.log(`API budget for this run: ${budget} units (${quota.used} used today)`);

    // Channels whose videos worked out, least recently listed first. "UUSH" + id lists only Shorts.
    const due = Object.entries(channels)
      .filter(([id, c]) => c.good > 0 && c.good >= c.bad && (!pulled[id] || Date.now() - Date.parse(pulled[id]) > CHANNEL_EVERY_DAYS * 864e5))
      .sort((a, b) => (pulled[a[0]] ?? '').localeCompare(pulled[b[0]] ?? ''));
    for (const [id, c] of due) {
      if (spent() + 2 > budget * 0.4) break;
      try {
        const r = await api<{ items?: { contentDetails: { videoId: string } }[] }>(
          'playlistItems',
          { part: 'contentDetails', playlistId: 'UUSH' + id.slice(2), maxResults: 50 },
          1,
        );
        for (const it of r.items ?? []) if (!known.has(it.contentDetails.videoId)) found.set(it.contentDetails.videoId, 'channel');
      } catch (e) {
        console.warn(`Channel ${c.name}: ${(e as Error).message.split('\n')[0]}`);
      }
      pulled[id] = new Date().toISOString();
    }

    // Searches, least recently run first, each with a random order and time window for variety.
    {
      // Easy-Chinese searches first and always, then the general mix while the queue isn't too
      // long; once it is, the easy searches get the whole budget.
      const byAge = (list: string[]) => [...list].sort((a, b) => (searches[a] ?? '').localeCompare(searches[b] ?? '') || Math.random() - 0.5);
      const easy = byAge(BEGINNER_QUERIES);
      const order = [...easy, ...byAge(QUERIES)];
      for (const q of order) {
        const beginner = easy.includes(q);
        if (spent() + 100 + 5 > budget) break;
        // A third of the budget, or all of it while the queue is too long for the general mix.
        const easyShare = queue.length + found.size >= QUEUE_MAX ? budget : budget / 3;
        if (beginner && spent() + 100 > easyShare + 100 && easy.indexOf(q) > 0) continue;
        if (!beginner && queue.length + found.size >= QUEUE_MAX) break;
        const sort = ['relevance', 'date', 'viewCount', 'rating'][Math.floor(Math.random() * 4)];
        const params: Record<string, string | number> = {
          part: 'id', type: 'video', videoDuration: 'short', videoEmbeddable: 'true', maxResults: 50,
          q, order: sort, relevanceLanguage: 'zh-Hans', safeSearch: beginner ? 'strict' : 'moderate',
        };
        // Half the time, a random year from the last four, so results don't repeat.
        if (sort !== 'date' && Math.random() < 0.5) {
          const yearsAgo = 1 + Math.floor(Math.random() * 4);
          params.publishedAfter = new Date(Date.now() - yearsAgo * 365 * 864e5).toISOString();
          params.publishedBefore = new Date(Date.now() - (yearsAgo - 1) * 365 * 864e5).toISOString();
        }
        try {
          const r = await api<{ items?: { id: { videoId?: string } }[] }>('search', params, 100);
          let n = 0;
          for (const it of r.items ?? []) {
            const id = it.id.videoId;
            if (id && !known.has(id) && !found.has(id)) {
              found.set(id, q);
              n++;
            }
          }
          console.log(`Search "${q}" (${sort}): ${n} new`);
        } catch (e) {
          console.warn(`Search "${q}": ${(e as Error).message.split('\n')[0]}`);
          if (quota.used >= DAILY_UNITS) break;
        }
        searches[q] = new Date().toISOString();
      }
    }

    // Details for everything found, 50 at a time (1 unit each).
    const ids = [...found.keys()];
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      try {
        const r = await api<{ items?: VideoResource[] }>(
          'videos',
          { part: 'snippet,contentDetails,status,player', id: chunk.join(','), maxHeight: 1000 },
          1,
        );
        for (const v of r.items ?? []) {
          if (!usable(v)) {
            newSeen[v.id] = 'filtered';
            continue;
          }
          queue.push({ id: v.id, t: v.snippet.title, c: v.snippet.channelTitle, ci: v.snippet.channelId, d: seconds(v.contentDetails.duration), k: found.get(v.id)! });
          if (!channels[v.snippet.channelId]) newChannels[v.snippet.channelId] = v.snippet.channelTitle;
        }
      } catch (e) {
        console.warn(`Video details: ${(e as Error).message.split('\n')[0]}`);
      }
    }
    console.log(`Used ${spent()} units this run, ${quota.used} today.`);
  } else {
    console.log('No YOUTUBE_API_KEY: using yt-dlp search instead.');
    const byAge = (list: string[]) => [...list].sort((a, b) => (searches[a] ?? '').localeCompare(searches[b] ?? '') || Math.random() - 0.5);
    for (const q of [...byAge(BEGINNER_QUERIES).slice(0, 3), ...byAge(QUERIES).slice(0, 3)]) {
      if (queue.length >= QUEUE_MAX) break;
      try {
        const out = execFileSync(PYTHON, ['-m', 'yt_dlp', '--flat-playlist', '--dump-single-json', '--no-warnings', `ytsearch40:${q} #shorts`], { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 << 20 });
        const entries = (JSON.parse(out).entries ?? []) as { id: string; title?: string; channel?: string; channel_id?: string; duration?: number }[];
        let n = 0;
        for (const e of entries) {
          const d = e.duration ?? 0;
          if (!e.id || known.has(e.id) || !d || d > MAX_SECONDS) continue;
          if (!hasHan(e.title ?? '') || looksJapaneseOrKorean(e.title ?? '') || looksCantonese(e.title ?? '')) continue;
          known.add(e.id);
          queue.push({ id: e.id, t: e.title ?? '', c: e.channel ?? '', ci: e.channel_id ?? '', d, k: q });
          if (e.channel_id && !channels[e.channel_id]) newChannels[e.channel_id] = e.channel ?? '';
          n++;
        }
        console.log(`Search "${q}": ${n} new`);
      } catch (e) {
        console.warn(`Search "${q}": ${(e as Error).message.split('\n')[0]}`);
      }
      searches[q] = new Date().toISOString();
    }
  }

  // Mix the newly found videos in among the waiting ones, so one channel or topic doesn't run in a block.
  const fresh = queue.splice(before);
  for (let i = fresh.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [fresh[i], fresh[j]] = [fresh[j], fresh[i]];
  }

  if (fresh.length || Object.keys(newSeen).length) {
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}`;
    writeJson(`state/found/${name}.json`, { queue: fresh, seen: newSeen, channels: newChannels } satisfies Found);
  }
  writeJson('state/discover.json', own, true);
  console.log(`Found ${fresh.length} new videos; ${before + fresh.length} waiting.`);
}

await main();
