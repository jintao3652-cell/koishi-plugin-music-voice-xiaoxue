import { Context, Schema, h, isNullable } from 'koishi'
import { } from 'koishi-plugin-puppeteer'

import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import url from 'node:url';

export const name = 'music-voice'
export const inject = {
  required: ["logger", "http", "i18n"],
  optional: ['puppeteer']
}

export const usage = `

---

<a target="_blank" href="https://github.com/idranme/koishi-plugin-music-voice?tab=readme-ov-file#%E4%BD%BF%E7%94%A8%E8%AF%A6%E6%83%85">➤ 食用方法点此获取</a>

本插件旨在 安装后即可语音点歌。

支持网易云音乐、酷狗音乐和QQ音乐。

---

## 开启插件前，请确保以下服务已经启用！

### 所需服务：

- [puppeteer服务](/market?keyword=puppeteer) （可选安装）

- [http服务](/market?keyword=http+email:shigma10826@gmail.com) （已默认开启）

- [logger服务](/market?keyword=logger+email:shigma10826@gmail.com) （已默认开启）

- i18n服务 （已默认开启）

此外可能还需要这些服务才能发送语音：

- [ffmpeg服务](/market?keyword=ffmpeg)  （可选安装）

- [silk服务](/market?keyword=silk)  （可选安装）

---
`

export const Config = Schema.intersect([
  Schema.object({
    commandName: Schema.string().description('使用的指令名称').default('music'),
    commandAlias: Schema.string().description('使用的指令别名').default('mdff'),
    generationTip: Schema.string().description('生成语音时返回的文字提示内容').default('生成语音中…'),
    waitForTimeout: Schema.natural().min(1).step(1).description('等待用户选择歌曲序号的最长时间 （秒）').default(45),
  }).description('基础设置'),

  Schema.object({
    searchSources: Schema.array(Schema.union([
      Schema.const('netease').description('网易云音乐'),
      Schema.const('kugou').description('酷狗音乐'),
      Schema.const('qqmusic').description('QQ音乐'),
    ])).role('checkbox').description('选择搜索源').default(['netease', 'kugou']),
  }).description('搜索源设置'),

  Schema.object({
    kugouApiBaseUrl: Schema.string().description('KuGouMusicApi 服务地址').default('http://127.0.0.1:3000'),
    kugouApiCookie: Schema.string().description('KuGouMusicApi 登录 Cookie（可选）').default(''),
    kugouApiToken: Schema.string().description('KuGouMusicApi token（可选）').default(''),
    kugouUserId: Schema.string().description('KuGouMusicApi 用户 ID（可选）').default(''),
    kugouLoginPhone: Schema.string().description('酷狗登录手机号（可选，用于启动时自动登录）').default(''),
    kugouLoginPassword: Schema.string().role('secret').description('酷狗登录密码').default(''),
    qqmusicApiBaseUrl: Schema.string().description('VKeys API 服务地址').default('https://api.vkeys.cn'),
    qqmusicQuality: Schema.number().min(0).max(16).step(1).description('QQ音乐最大音质（0-16，默认14；不推荐15、16）').default(14),
  }).description('API密钥设置'),

  Schema.object({
    imageMode: Schema.boolean().description('开启后 返回图片歌单（需要puppeteer服务）<br>关闭后 返回文本歌单').default(false),
  }).description('歌单渲染设置'),
  Schema.union([
    Schema.object({
      imageMode: Schema.const(true).required(),
      textChannel: Schema.string().description('图片歌单的文字颜色').role('color').default("rgba(255, 255, 255, 1)"),
      backgroundChannel: Schema.string().description('图片歌单的背景颜色').role('color').default("rgba(0, 0, 0, 1)"),
    }),
    Schema.object({}),
  ]),

  Schema.object({
    searchListCount: Schema.natural().description('网易云搜索歌曲列表的数量').default(20),
    kugouSearchCount: Schema.natural().description('酷狗搜索歌曲列表的数量（API默认返回20首）').default(20),
    qqmusicSearchCount: Schema.natural().description('QQ音乐搜索歌曲列表的数量（API默认返回20首）').default(20),
    exitCommandList: Schema.array(String).role('table').description('退出选择指令。<br>一行一个指令').default(["0", "不听了"]),
    menuExitCommandTip: Schema.boolean().description('是否在歌单内容的后面，加上`退出选择指令`的文字提示').default(false),
    recall: Schema.boolean().description('是否在发送语音后撤回 `generationTip`').default(true),
    maxSongDuration: Schema.natural().min(1).step(1).description('歌曲最长持续时间（分钟）').default(30),
  }).description('进阶设置'),

  Schema.object({
    useProxy: Schema.boolean().description('是否使用 Apifox Web Proxy 代理请求（适用于海外用户）').default(false),
    metingAPI: Schema.union([
      Schema.const('api.injahow.cn').description('（推荐）`api.injahow.cn`').experimental(),
      Schema.const('api.qijieya.cn').description('（推荐）`api.qijieya.cn`').experimental(),
    ]).description("获取音乐直链的后端API").default("api.qijieya.cn"),
    srcToWhat: Schema.union([
      Schema.const('text').description('文本 h.text'),
      Schema.const('audio').description('语音 h.audio'),
      Schema.const('audiobuffer').description('语音（buffer） h.audio'),
      Schema.const('video').description('视频 h.video'),
      Schema.const('file').description('文件 h.file'),
    ]).role('radio').default("audio").description('歌曲信息的的返回格式'),
  }).description('调试设置'),

  Schema.object({
    loggerinfo: Schema.boolean().default(false).description("日志调试模式"),
  }).description('开发者选项'),
])

interface SongData {
  id: number | string;
  name: string;
  artists: string;
  albumName: string;
  duration: number;
  lrc?: string;
  source: 'netease' | 'kugou' | 'qqmusic';
  qqmusicId?: number;
  qqmusicMid?: string;
  qqmusicType?: number;
}

interface NetEaseSearchResponse {
  result?: {
    songs?: NetEaseSongItem[];
  };
}

interface NetEaseSongItem {
  id: number;
  name: string;
  artists: { name: string }[];
  album: { name: string };
  duration: number;
}

// KuGou 搜索接口响应
interface KugouSearchResponse {
  code?: number;
  data?: {
    lists?: Array<{
      FileName: string;      // 歌曲名 - 歌手名
      FileHash: string;      // 歌曲hash，用于获取详情
      SongName: string;      // 歌曲名
      SingerName: string;    // 歌手名
      AlbumName?: string;    // 专辑名
      Duration: number;      // 时长（毫秒）
    }>;
  };
}

// KuGou 获取歌曲URL接口响应
interface KugouUrlResponse {
  code: number;
  msg?: string;
  data?: {
    play_url?: string;     // 播放链接
    lyrics?: string;       // 歌词
    img?: string;          // 封面
    author_name?: string;  // 歌手
    song_name?: string;    // 歌曲名
    album_name?: string;   // 专辑名
  };
}

interface QQMusicSongItem {
  id: number;
  mid: string;
  song: string;
  subtitle?: string;
  album?: string;
  singer?: string;
  singer_list?: Array<{ name?: string; title?: string }>;
  cover?: string;
  type?: number;
  interval?: string;
  quality?: string;
  grp?: QQMusicSongItem[];
}

interface QQMusicSearchResponse {
  code: number;
  message?: string;
  data?: QQMusicSongItem[];
}

interface QQMusicPlayResponse {
  code: number;
  message?: string;
  data?: QQMusicSongItem & {
    url?: string;
    link?: string;
    size?: string;
    kbps?: string;
    ekey?: string;
  };
}

export function apply(ctx: Context, config: Config) {
  ctx.on('ready', async () => {

    const logger = ctx.logger('music-voice')
    let kugouCookie = config.kugouApiCookie
    let kugouToken = config.kugouApiToken
    let kugouUserId = config.kugouUserId
    const kugouHeaders = () => ({
      ...(kugouCookie ? { cookie: kugouCookie } : {}),
      ...(kugouToken ? { token: kugouToken } : {}),
    })
    if (!kugouCookie && config.kugouLoginPhone && config.kugouLoginPassword) {
      try {
        const base = config.kugouApiBaseUrl.replace(/\/$/, '')
        const login: any = await ctx.http.get(`${base}/login/phone`, { params: { phone: config.kugouLoginPhone, password: config.kugouLoginPassword }, responseType: 'json' })
        const body = login?.body || login
        kugouCookie = body?.cookie || body?.data?.cookie || ''
        kugouToken = body?.token || body?.data?.token || kugouToken
        if (!kugouCookie && !kugouToken) logger.warn('KuGouMusicApi 登录未返回 cookie/token，请检查账号或接口版本')
      } catch (error) {
        logger.warn('KuGouMusicApi 登录失败，继续使用匿名接口', error)
      }
    }

    ctx.i18n.define("zh-CN", {
      commands: {
        [config.commandName]: {
          description: `搜索歌曲并播放音乐`,
          messages: {
            "nokeyword": `请输入歌曲相关信息。\n➣示例：/${config.commandName} 蔚蓝档案`,
            "songlisterror": "无法获取歌曲列表，请稍后再试。",
            "invalidKeyword": "无法获取歌曲列表，请尝试更换关键词。",
            "exitCommandTip": "退出选择请发 [{0}] 中的任意内容<br/><br/>",
            "imageGenerationFailed": "生成图片歌单失败，请检查 puppeteer 服务是否正常。",
            "imageListPrompt": "{0}请在 {1} 秒内，\n输入歌曲对应的序号",
            "textListPrompt": "{0}<br/><br/>{1}请在 {2} 秒内，<br/>输入歌曲对应的序号",
            "promptTimeout": "输入超时，已取消点歌。",
            "exitPrompt": "已退出歌曲选择。",
            "invalidNumber": "序号输入错误，已退出歌曲选择。",
            "durationExceeded": "歌曲持续时间超出限制。",
            "getSongFailed": "获取歌曲失败，请稍后再试。",
          }
        },
      }
    });

    ctx.command(`${config.commandName || "music"} <keyword:text>`)
      .alias(config.commandAlias || "mdff")
      .option('number', '-n <number:number> 歌曲序号')
      .action(async ({ session, options = {} as CommandOptions }, keyword) => {
        if (!session) {
          return '当前上下文不支持点歌交互。'
        }

        const recallTipMessage = async (messageId?: string) => {
          if (!config.recall || !messageId || !session.channelId) return
          await session.bot.deleteMessage(session.channelId, messageId)
        }

        if (!keyword) return session.text(".nokeyword")
        logInfo(session.stripped.content)
        
        let neteaseData: SongData[] = [];
        let kugouData: SongData[] = [];
        let qqmusicData: SongData[] = [];

        try {
          // 根据配置的搜索源进行搜索
          const searchPromises = [];
          
          if (config.searchSources.includes('netease')) {
            searchPromises.push(searchNetEase(keyword, config.searchListCount));
          } else {
            searchPromises.push(Promise.resolve([]));
          }
          
          if (config.searchSources.includes('kugou')) {
            searchPromises.push(searchKugou(keyword, config.kugouSearchCount));
          } else {
            searchPromises.push(Promise.resolve([]));
          }
          
          if (config.searchSources.includes('qqmusic')) {
            searchPromises.push(searchQQMusic(keyword, config.qqmusicSearchCount));
          } else {
            searchPromises.push(Promise.resolve([]));
          }

          const [neteaseResult, kugouResult, qqmusicResult] = await Promise.allSettled(searchPromises);

          if (neteaseResult.status === 'fulfilled') {
            neteaseData = neteaseResult.value;
          } else {
            logger.warn('获取网易云音乐数据时发生错误', neteaseResult.reason)
          }

          if (kugouResult.status === 'fulfilled') {
            kugouData = kugouResult.value;
          } else {
            logger.warn('获取酷狗音乐数据时发生错误', kugouResult.reason)
          }

          if (qqmusicResult.status === 'fulfilled') {
            qqmusicData = qqmusicResult.value;
          } else {
            logger.warn('获取QQ音乐数据时发生错误', qqmusicResult.reason)
          }

        } catch (err: any) {
          logger.warn('获取音乐数据时发生错误', err.message)
          return session.text(".songlisterror")
        }

        // 如果没有启用任何源，或者所有源都没有数据
        const enabledSources = config.searchSources;
        if (enabledSources.length === 0) {
          return session.text(".invalidKeyword")
        }
        
        const hasNetEaseData = enabledSources.includes('netease') && neteaseData.length > 0;
        const hasKugouData = enabledSources.includes('kugou') && kugouData.length > 0;
        const hasQQMusicData = enabledSources.includes('qqmusic') && qqmusicData.length > 0;
        
        if (!hasNetEaseData && !hasKugouData && !hasQQMusicData) {
          return session.text(".invalidKeyword")
        }

        // 生成歌单文本
        let listText = '';
        let currentIndex = 0;

        // 创建一个数组来跟踪每个平台的数据和显示信息
        const platformData = [
          { name: '网易云音乐', data: neteaseData, enabled: config.searchSources.includes('netease') && neteaseData.length > 0 },
          { name: '酷狗音乐', data: kugouData, enabled: config.searchSources.includes('kugou') && kugouData.length > 0 },
          { name: 'QQ音乐', data: qqmusicData, enabled: config.searchSources.includes('qqmusic') && qqmusicData.length > 0 }
        ];

        // 只显示启用的平台
        const enabledPlatforms = platformData.filter(p => p.enabled);

        // 合并所有数据到 allData 中，按照配置的顺序
        const allData: SongData[] = [];
        for (let i = 0; i < enabledPlatforms.length; i++) {
          const platform = enabledPlatforms[i];
          listText += formatSongList(platform.data, platform.name, currentIndex);
          currentIndex += platform.data.length;
          allData.push(...platform.data);
          
          // 如果不是最后一个平台，添加换行
          if (i < enabledPlatforms.length - 1) {
            listText += '<br/><br/>';
          }
        }

        // 添加调试日志
        logInfo(`总歌曲数量: ${allData.length}`);
        logInfo(`网易云数量: ${neteaseData.length}`);
        logInfo(`酷狗数量: ${kugouData.length}`);
        logInfo(`QQ音乐数量: ${qqmusicData.length}`);
        logInfo(`启用的平台: ${enabledPlatforms.map(p => p.name).join(', ')}`);

        // 如果所有平台都没有数据
        if (allData.length === 0) {
          return session.text(".invalidKeyword")
        }
        
        const exitCommands = config.exitCommandList;
        const exitCommandTip = config.menuExitCommandTip ? session.text(".exitCommandTip", [exitCommands.join(', ')]) : ''
        let selected: SongData;
        let quoteId = session.messageId;

        if (options.number !== undefined) {
          const serialNumber = options.number;
          if (!Number.isInteger(serialNumber) || serialNumber < 1 || serialNumber > allData.length) {
            return `${h.quote(quoteId)}` + session.text(".invalidNumber");
          }
          selected = allData[serialNumber - 1];
        } else {
          if (config.imageMode) {
            const imageBuffer = await generateSongListImage(listText, config)
            if (!imageBuffer) {
              return session.text(".imageGenerationFailed");
            }
            const payload = [
              h.quote(quoteId),
              h.image(imageBuffer, 'image/png'),
              h.text(session.text(".imageListPrompt", [exitCommandTip.replaceAll('<br/>', '\n'), config.waitForTimeout]))
            ]
            const msg = await session.send(payload)
            quoteId = msg.at(-1)
          } else {
            const payload = `${h.quote(quoteId)}` + session.text(".textListPrompt", [listText, exitCommandTip, config.waitForTimeout])
            const msg = await session.send(h.unescape(payload))
            quoteId = msg.at(-1)
          }

          const input = await session.prompt((promptSession) => {
            quoteId = promptSession.messageId
            return h.select(promptSession.elements ?? [], 'text').join('')
          }, { timeout: config.waitForTimeout * 1000 })

          if (isNullable(input)) return `${quoteId ? h.quote(quoteId) : ''}` + session.text(".promptTimeout")

          if (exitCommands.includes(input)) {
            return `${h.quote(quoteId)}` + session.text(".exitPrompt")
          }

          const serialNumber = +input
          if (!Number.isInteger(serialNumber) || serialNumber < 1 || serialNumber > allData.length) {
            return `${h.quote(quoteId)}` + session.text(".invalidNumber")
          }

          selected = allData[serialNumber - 1]
        }

        const interval = selected.duration / 1000;
        const [tipMessageId] = await session.send(h.quote(quoteId) + `` + h.text(config.generationTip))
        
        try {
          let src: string = '';
          
          // 根据歌曲来源选择不同的API
          if (selected.source === 'netease') {
            if (config.metingAPI === 'api.injahow.cn') {
              src = `https://api.injahow.cn/meting/?type=url&id=${selected.id}`;
            } else if (config.metingAPI === 'api.qijieya.cn') {
              src = `https://api.qijieya.cn/meting/?type=url&id=${selected.id}`;
            }
          } else if (selected.source === 'kugou') {
            // 使用 KuGouMusicApi /song/url 接口，传入 hash 获取播放链接
            const base = config.kugouApiBaseUrl.replace(/\/$/, '')
            logInfo('获取酷狗播放链接，hash:', selected.id)
            try {
              const kugouResponse: any = await ctx.http.get(`${base}/song/url`, {
                params: { id: String(selected.id) },
                headers: kugouHeaders(),
                responseType: 'json',
              })
              logInfo('酷狗 song/url 返回:', JSON.stringify(kugouResponse).substring(0, 300))
              // KuGouMusicApi /song/url 返回结构：{ code: 1, data: { play_url: '...' } }
              const playUrl: string =
                kugouResponse?.data?.play_url ||
                kugouResponse?.data?.url ||
                kugouResponse?.play_url ||
                kugouResponse?.url ||
                ''
              if (!playUrl || !playUrl.startsWith('http')) {
                throw new Error('酷狗接口未返回有效播放链接，请检查 hash 是否正确或版权限制')
              }
              src = playUrl
              logInfo('酷狗播放链接:', src)
            } catch (error) {
              logger.error('获取酷狗播放链接失败', error)
              throw new Error('获取酷狗播放链接失败')
            }
          } else if (selected.source === 'qqmusic') {
            const base = config.qqmusicApiBaseUrl.replace(/\/$/, '')
            try {
              const params = selected.qqmusicMid
                ? { mid: selected.qqmusicMid, type: selected.qqmusicType ?? 0, quality: config.qqmusicQuality }
                : { id: selected.qqmusicId ?? Number(selected.id), type: selected.qqmusicType ?? 0, quality: config.qqmusicQuality }
              const response = await ctx.http.get<QQMusicPlayResponse>(`${base}/v2/music/tencent`, {
                params,
                responseType: 'json',
              })
              logInfo('VKeys QQ音乐点歌返回:', JSON.stringify(response).substring(0, 500))
              src = response?.data?.url || ''
              if (!src || !src.startsWith('http')) {
                throw new Error(response?.message || 'VKeys API 未返回有效播放链接')
              }
            } catch (error) {
              logger.error('获取QQ音乐URL失败', error)
              throw new Error('获取QQ音乐播放链接失败')
            }
          }
          
          logInfo('最终音频URL:', src)
          logInfo('发送类型:', config.srcToWhat)
          
          if (interval * 1000 > config.maxSongDuration * 1000 * 60) {
            await recallTipMessage(tipMessageId)
            return `${h.quote(quoteId)}` + session.text(".durationExceeded")
          }
          
          // 发送音乐
          switch (config.srcToWhat) {
            case 'text':
              await session.send(h.text(src));
              break;
            case 'audio':
              // 确保src是有效的音频链接
              if (!src || !src.startsWith('http')) {
                logger.error('无效的音频链接:', src);
                throw new Error('音频链接无效');
              }
              if (selected.source === 'qqmusic') {
                const audioBuffer = await downloadQQMusicAudio(selected, src)
                logInfo(`QQ音乐音频已下载，大小: ${(audioBuffer.length / 1024 / 1024).toFixed(2)} MB`)
                await session.send(h.audio(audioBuffer, 'audio/mpeg'))
              } else {
                await session.send(h.audio(src));
              }
              break;
            case 'audiobuffer': {
              // 确保src是有效的音频链接
              if (!src || !src.startsWith('http')) {
                logger.error('无效的音频链接:', src);
                throw new Error('音频链接无效');
              }
              try {
                if (selected.source === 'qqmusic') {
                  const audioBuffer = await downloadQQMusicAudio(selected, src)
                  await session.send(h.audio(audioBuffer, 'audio/mpeg'))
                  break
                }
                const audioResponse = await ctx.http.get(src, { 
                  responseType: 'arraybuffer',
                  headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                    'Referer': 'https://www.kugou.com/'
                  }
                });
                const audioBuffer = Buffer.from(audioResponse);
                await session.send(h.audio(audioBuffer, 'audio/mpeg'));
              } catch (error) {
                logger.error('下载音频失败，尝试发送链接', error);
                // 降级为发送链接
                await session.send(h.audio(src));
              }
              break;
            }
            case 'video': {
              await session.send(h.video(src));
              break;
            }
            case 'file': {
              const tempFilePath = await downloadFile(src);
              if (!tempFilePath) {
                throw new Error('下载文件失败');
              }
              const fileUrl = url.pathToFileURL(tempFilePath).href;
              logInfo(fileUrl)
              await session.send(h.file(fileUrl));
              await fs.unlinkSync(tempFilePath);
              break;
            }
            default:
              ctx.logger.error(`Unsupported send type: ${config.srcToWhat}`);
              return
          }

          await recallTipMessage(tipMessageId)
        } catch (error) {
          await recallTipMessage(tipMessageId)
          logger.error('获取歌曲详情或发送语音失败', error);
          return `${h.quote(quoteId)}` + session.text(".getSongFailed")
        }
      })

    // KuGouMusicApi 功能接口：覆盖用户信息、VIP、听歌历史及独立搜索。
    const kugouApi = async (path: string, params: Record<string, any> = {}) => {
      const base = config.kugouApiBaseUrl.replace(/\/$/, '')
      try {
        const requestParams = { ...params }
        // KuGouMusicApi requires authentication in the cookie query parameter
        // for search and several user endpoints (headers alone are insufficient).
        if (kugouCookie && !requestParams.cookie) requestParams.cookie = kugouCookie
        if (kugouToken && !requestParams.token) requestParams.token = kugouToken
        if (kugouUserId && !requestParams.userid) requestParams.userid = kugouUserId
        return await ctx.http.get(`${base}${path}`, { params: requestParams, headers: kugouHeaders(), responseType: 'json' })
      } catch (error: any) {
        const status = error?.response?.status || error?.status || ''
        const wrapped = new Error(`KuGouMusicApi 请求失败${status ? ` (${status})` : ''}，请确认服务已启动且登录凭据有效。`)
        ;(wrapped as any).response = error?.response
        ;(wrapped as any).data = error?.response?.data || error?.data
        throw wrapped
      }
    }
    const findQrKey = (value: any): string => {
      if (!value) return ''
      if (typeof value === 'string') {
        try { return findQrKey(JSON.parse(value)) } catch { return '' }
      }
      if (typeof value !== 'object') return ''
      for (const name of ['key', 'unikey', 'uuid', 'qrKey', 'qrcode']) {
        if (typeof value[name] === 'string' && value[name]) return value[name]
      }
      for (const child of Object.values(value)) {
        const result = findQrKey(child)
        if (result) return result
      }
      return ''
    }
    const findQrImage = (value: any): string => {
      if (!value) return ''
      if (typeof value === 'string') return value.startsWith('data:image/') ? value : ''
      if (typeof value !== 'object') return ''
      for (const name of ['qrcode_img', 'qrimg', 'qr_img', 'image']) {
        if (typeof value[name] === 'string' && value[name]) return value[name]
      }
      for (const child of Object.values(value)) {
        const result = findQrImage(child)
        if (result) return result
      }
      return ''
    }
    ctx.command('kugou-search <keyword:text>')
      .alias('kgsearch')
      .option('limit', '-l <limit:number>')
      .action(async ({ session, options }, keyword) => {
        if (!keyword) return '请输入搜索关键词。'
        const songs = await searchKugou(keyword, options?.limit || config.kugouSearchCount)
        if (!songs.length) return '未找到酷狗歌曲。'
        return songs.map((song, i) => `${i + 1}. ${song.name} - ${song.artists}`).join('\n')
      })
    ctx.command('kugou-login-qr')
      .action(async ({ session }) => {
        if (!session) return
        try {
        const keyRes: any = await kugouApi('/login/qr/key', { timestamp: Date.now() })
        const keyBody = keyRes?.body || keyRes
        const key = findQrKey(keyBody)
        if (!key) {
          logger.warn('KuGouMusicApi 二维码 key 响应格式未知', keyBody)
          return `无法获取酷狗登录二维码 key：${keyBody?.message || keyBody?.msg || '接口未返回 key，请检查 API 地址和版本。'}`
        }
        const qrRes: any = await kugouApi('/login/qr/create', { key, qrimg: 1, timestamp: Date.now() })
        const qrBody = qrRes?.body || qrRes
        const base64 = findQrImage(qrBody)
        const content = base64 ? [h.image(Buffer.from(String(base64).replace(/^data:image\/\w+;base64,/, ''), 'base64'), 'image/png'), h.text('请使用酷狗 App 扫描二维码，等待登录...')] : `请使用酷狗 App 扫描二维码：${qrBody?.data?.qrcode || qrBody?.qrcode || '二维码内容获取失败'}`
        await session.send(content)
        for (let i = 0; i < 60; i++) {
          await new Promise(resolve => setTimeout(resolve, 3000))
          let checkRes: any
          try {
            checkRes = await kugouApi('/login/qr/check', { key, timestamp: Date.now() })
          } catch (error: any) {
            // Some API versions use HTTP 4xx while the QR code is still pending.
            checkRes = error?.response?.data || error?.response?.body || error?.data
            if (!checkRes) continue
          }
          const check = checkRes?.body || checkRes
          const status = Number(check?.data?.code ?? check?.data?.status ?? check?.code ?? check?.status)
          if (status === 4) {
            kugouToken = check?.data?.token || check?.token || kugouToken
            kugouUserId = String(check?.data?.userid || check?.data?.user_id || check?.userid || check?.user_id || kugouUserId || '')
            kugouCookie = check?.data?.cookie || check?.cookie || kugouCookie
            if (!kugouCookie && kugouToken) kugouCookie = `token=${kugouToken}`
            const setCookie = checkRes?.headers?.['set-cookie'] || checkRes?.headers?.get?.('set-cookie')
            if (!kugouCookie && setCookie) kugouCookie = Array.isArray(setCookie) ? setCookie.map((item: string) => item.split(';')[0]).join('; ') : String(setCookie).split(';')[0]
            return '酷狗二维码登录成功。'
          }
          if (status === 0) return '二维码已过期，请重新执行 kugou-login-qr。'
        }
        return '二维码登录超时，请重新执行 kugou-login-qr。'
        } catch (error: any) {
          return `${error?.message || error}\n请确认 KuGouMusicApi 版本支持 /login/qr/key、/login/qr/create 和 /login/qr/check。`
        }
      })
    ctx.command('kugou-user')
      .action(async () => {
        try { return JSON.stringify(await kugouApi('/user/detail')) }
        catch (error: any) { return error.message }
      })
    ctx.command('kugou-vip')
      .action(async () => {
        try { return JSON.stringify(await kugouApi('/user/vip_detail')) }
        catch (error: any) { return error.message }
      })
    ctx.command('kugou-history <type:string>')
      .option('limit', '-l <limit:number>')
      .action(async ({ options }, type = 'recent') => {
        const path = type === 'rank' ? '/user/record/rank' : '/user/record/recent'
        try { return JSON.stringify(await kugouApi(path, { limit: options?.limit || 20 })) }
        catch (error: any) { return error.message }
      })

    async function downloadFile(url: string) {
      try {
        const file = await ctx.http.file(url);
        const contentType = file.type || file.mime;
        let ext = '.mp3';
        if (contentType) {
          if (contentType.includes('audio/mpeg')) {
            ext = '.mp3';
          } else if (contentType.includes('audio/mp4')) {
            ext = '.m4a';
          } else if (contentType.includes('audio/wav')) {
            ext = '.wav';
          } else if (contentType.includes('audio/flac')) {
            ext = '.flac';
          }
        }
        let filename = crypto.randomBytes(8).toString('hex') + ext;
        const filePath = path.join(os.tmpdir(), filename);
        const buffer = Buffer.from(file.data);
        await fs.writeFileSync(filePath, buffer);
        return filePath;
      } catch (error) {
        logger.error('文件下载失败:', error);
        return null;
      }
    }

    function logInfo(...args: any[]) {
      if (config.loggerinfo) {
        (logger.info as (...args: any[]) => void)(...args);
      }
    }

    async function requestWithProxy(targetUrl: string): Promise<any> {
      const proxyUrl = 'https://web-proxy.apifox.cn/api/v1/request';

      try {
        const response = await ctx.http.post(proxyUrl, {}, {
          headers: {
            'api-u': targetUrl,
            'api-o0': 'method=GET, timings=true, timeout=3000',
            'Content-Type': 'application/json'
          }
        });

        return response;
      } catch (error) {
        logger.error('代理请求失败', error);
        throw error;
      }
    }

    async function searchNetEase(keyword: string, limit: number = 10): Promise<SongData[]> {
      const searchApiUrl = `http://music.163.com/api/search/get/web?csrf_token=hlpretag=&hlposttag=&s=${encodeURIComponent(keyword)}&type=1&offset=0&total=true&limit=${limit}`;

      try {
        let searchApiResponse: any;

        if (config.useProxy) {
          logInfo('使用代理请求网易云音乐API');
          searchApiResponse = await requestWithProxy(searchApiUrl);
        } else {
          logInfo('直接请求网易云音乐API');
          searchApiResponse = await ctx.http.get(searchApiUrl);
        }

        // 处理响应，可能是字符串或对象
        const parsedSearchApiResponse: NetEaseSearchResponse = typeof searchApiResponse === 'string' 
          ? JSON.parse(searchApiResponse) 
          : searchApiResponse;

        const searchData = parsedSearchApiResponse.result;

        if (!searchData || !searchData.songs || searchData.songs.length === 0) {
          return [];
        }

        const songList: SongData[] = searchData.songs.map((song): SongData => {
          return {
            id: song.id,
            name: song.name,
            artists: song.artists.map(artist => artist.name).join('/'),
            albumName: song.album.name,
            duration: song.duration,
            source: 'netease'
          };
        });
        logInfo(songList)
        return songList;
      } catch (error) {
        logger.error('网易云音乐搜索出错', error);
        return [];
      }
    }

    async function searchKugou(keyword: string, limit: number = 20): Promise<SongData[]> {
      // KuGouMusicApi /search 接口，参数：keywords, pagesize, page
      const base = config.kugouApiBaseUrl.replace(/\/$/, '')
      try {
        const res: any = await ctx.http.get(`${base}/search`, {
          params: { keywords: keyword, pagesize: Math.min(limit, 30), page: 1 },
          headers: kugouHeaders(),
          responseType: 'json',
        })
        logInfo('酷狗搜索原始返回:', JSON.stringify(res).substring(0, 400))

        // KuGouMusicApi 返回: { code: 1, data: { lists: [...] } }
        const lists: any[] = res?.data?.lists ?? []
        if (!lists.length) {
          logInfo('酷狗搜索无结果，code:', res?.code)
          return []
        }

        const songList: SongData[] = lists.slice(0, limit).map((song): SongData => {
          // Duration 单位为秒
          const durationSec = Number(song.Duration ?? song.duration ?? 0)
          return {
            id: song.FileHash || song.hash || song.audio_id || '',
            name: song.SongName || song.FileName?.split(' - ')[0] || '未知歌曲',
            artists: song.SingerName || song.singer || song.FileName?.split(' - ')[1] || '未知歌手',
            albumName: song.AlbumName || song.album_name || '',
            duration: durationSec * 1000,
            source: 'kugou',
          }
        })

        logInfo(`酷狗搜索成功: 共${songList.length}首`)
        return songList
      } catch (error) {
        logger.error('酷狗音乐搜索出错', error)
        return []
      }
    }

    function qqMusicDuration(value?: string): number {
      if (!value) return 0
      const chineseTime = value.match(/(?:(\d+)分)?(?:(\d+)秒)?/)
      if (chineseTime && (chineseTime[1] || chineseTime[2])) {
        return (Number(chineseTime[1] || 0) * 60 + Number(chineseTime[2] || 0)) * 1000
      }
      const parts = value.split(':').map(Number)
      if (parts.length === 2 && parts.every(Number.isFinite)) return (parts[0] * 60 + parts[1]) * 1000
      return 0
    }

    async function downloadQQMusicAudio(song: SongData, initialUrl: string): Promise<Buffer> {
      const base = config.qqmusicApiBaseUrl.replace(/\/$/, '')
      const attemptedUrls = new Set<string>()
      const qualities = [...new Set([config.qqmusicQuality, 8, 4, 0])]
      const identifiers: Array<Record<string, string | number>> = []
      if (song.qqmusicMid) identifiers.push({ mid: song.qqmusicMid })
      if (song.qqmusicId) identifiers.push({ id: song.qqmusicId })

      const tryDownload = async (url: string): Promise<Buffer | null> => {
        if (!url || attemptedUrls.has(url)) return null
        attemptedUrls.add(url)
        try {
          const data = await ctx.http.get<ArrayBuffer>(url, {
            responseType: 'arraybuffer',
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              'Referer': 'https://y.qq.com/',
            },
          })
          const buffer = Buffer.from(data)
          return buffer.length ? buffer : null
        } catch (error: any) {
          logger.warn(`QQ音乐文件下载失败 (${error?.response?.status || error?.message || 'unknown'})`)
          return null
        }
      }

      const initialBuffer = await tryDownload(initialUrl)
      if (initialBuffer) return initialBuffer

      for (const identifier of identifiers) {
        for (const quality of qualities) {
          const response = await ctx.http.get<QQMusicPlayResponse>(`${base}/v2/music/tencent`, {
            params: {
              ...identifier,
              type: song.qqmusicType ?? 0,
              quality,
              _t: Date.now(),
            },
            responseType: 'json',
          })
          const url = response?.data?.url || ''
          const buffer = await tryDownload(url)
          if (buffer) {
            logInfo(`QQ音乐使用音质 ${quality} 下载成功`)
            return buffer
          }
        }
      }

      throw new Error(`VKeys 返回的 QQ 音乐链接已失效或文件不存在（已尝试 ${attemptedUrls.size} 个链接）`)
    }

    async function searchQQMusic(keyword: string, limit: number = 20): Promise<SongData[]> {
      const base = config.qqmusicApiBaseUrl.replace(/\/$/, '')
      try {
        const response = await ctx.http.get<QQMusicSearchResponse>(`${base}/v2/music/tencent`, {
          params: { word: keyword, page: 1, num: Math.min(Math.max(limit, 1), 60) },
          responseType: 'json',
        })
        logInfo('VKeys QQ音乐搜索返回:', JSON.stringify(response).substring(0, 500))
        if (response?.code !== 200 || !Array.isArray(response.data)) {
          logger.warn('VKeys QQ音乐搜索失败:', response?.message || response?.code)
          return []
        }
        return response.data.map((song): SongData => ({
          id: song.mid || song.id,
          name: song.song || '未知歌曲',
          artists: song.singer || song.singer_list?.map(item => item.name || item.title).filter(Boolean).join('/') || '未知歌手',
          albumName: song.album || '',
          duration: qqMusicDuration(song.interval),
          source: 'qqmusic',
          qqmusicId: song.id,
          qqmusicMid: song.mid || undefined,
          qqmusicType: song.type ?? 0,
        }))
      } catch (error) {
        logger.error('VKeys QQ音乐搜索出错', error)
        return []
      }
    }

    async function generateSongListImage(listText: string, config: Config) {
      if (!ctx.puppeteer) {
        logger.warn('puppeteer 服务未启用，无法生成图片歌单。');
        return null;
      }
      const content = `
      <!DOCTYPE html>
      <html lang="zh">
        <head>
          <title>music</title>
          <meta charset="UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <style>
            body {
              margin: 0;
              font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Noto Sans SC", "Microsoft YaHei", SimSun, sans-serif;
              font-size: 16px;
              background: ${config.backgroundChannel};
              color: ${config.textChannel};
              min-height: 100vh;
            }
            #song-list {
              padding: 20px;
              display: inline-block; 
              max-width: 100%; 
              white-space: nowrap; 
              transform: scale(0.9);
            }
            s {
              text-decoration-thickness: 1.5px;
            }
          </style>
        </head>
        <body>
          <div id="song-list">${listText}</div>
        </body>
      </html>
    `
      const page = await ctx.puppeteer.page()
      try {
        await page.setContent(content, { waitUntil: 'load' })
        await page.evaluate(async () => {
          await document.fonts?.ready
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        })
        const list = await page.$('#song-list')
        if (!list) return null;
        return await list.screenshot({})
      } finally {
        await page.close()
      }
    }

    function formatSongList(data: SongData[], platform: string, startIndex: number) {
      if (data.length === 0) {
        return `<b>${platform}</b>: 暂无数据<br/>`;
      }
      
      const formatted = data.map((song, index) => {
        // 序号从 startIndex + 1 开始
        const songNumber = index + startIndex + 1;
        let item = `${songNumber}. ${song.name} -- ${song.artists}`;
        
        // 如果有专辑名，添加专辑名
        if (song.albumName && song.albumName.trim() !== '') {
          item += ` -- ${song.albumName}`;
        }
        
        // 如果是QQ音乐，添加标识
        if (song.source === 'qqmusic') {
          item += ' [QQ音乐]';
        }
        
        return item;
      }).join('<br/>');
      
      return `<b>${platform}</b> (共${data.length}首):<br/>${formatted}`;
    }

  })
}

type SearchSource = 'netease' | 'kugou' | 'qqmusic'
type SrcToWhat = 'text' | 'audio' | 'audiobuffer' | 'video' | 'file'

interface Config {
  commandName: string;
  commandAlias: string;
  generationTip: string;
  waitForTimeout: number;
  searchSources: SearchSource[];
  kugouApiBaseUrl: string;
  kugouApiCookie: string;
  kugouApiToken: string;
  kugouUserId: string;
  kugouLoginPhone: string;
  kugouLoginPassword: string;
  qqmusicApiBaseUrl: string;
  qqmusicQuality: number;
  imageMode: boolean;
  textChannel: string;
  backgroundChannel: string;
  searchListCount: number;
  kugouSearchCount: number;
  qqmusicSearchCount: number;
  exitCommandList: string[];
  menuExitCommandTip: boolean;
  recall: boolean;
  maxSongDuration: number;
  useProxy: boolean;
  metingAPI: 'api.injahow.cn' | 'api.qijieya.cn';
  srcToWhat: SrcToWhat;
  loggerinfo: boolean;
}

interface CommandOptions {
  number?: number;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
