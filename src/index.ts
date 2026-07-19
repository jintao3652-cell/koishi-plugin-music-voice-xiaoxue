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
    kugouApiKey: Schema.string().description('酷狗音乐API密钥（请到龙珠API获取KEY）').default(''),
    qqmusicApiKey: Schema.string().description('QQ音乐API密钥（请到龙珠API获取KEY）').default(''),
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
  kugouN?: number; // 酷狗音乐的序号（从1开始）
  qqmusicN?: number; // QQ音乐的序号（从1开始）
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

interface KugouSearchResponse {
  data?: {
    n: number;
    title: string;
    singer: string;
    hash: string;
    Duration: string;
  }[];
}

interface KugouUrlResponse {
  code: number;
  msg?: string;
  title?: string;
  singer?: string;
  cover?: string;
  link?: string;
  music_url?: string;
  lyrics?: string;
}

interface QQMusicSearchResponse {
  code?: number;
  data?: QQMusicSongItem[];
}

// 根据实际返回的数据结构调整接口
interface QQMusicSongItem {
  n: number;
  song_title: string;
  song_singer: string;
  // 可能没有的字段
  album?: string;
  duration?: string;
  mid?: string;
  music_url?: string;
  image_url?: string;
}

// 修改QQ音乐返回接口定义
interface QQMusicUrlResponse {
  code: number;
  msg?: string;
  song_title?: string;
  song_singer?: string;
  album?: string;
  duration?: string;
  music_url?: string;
  image_url?: string;
}

export function apply(ctx: Context, config: Config) {
  ctx.on('ready', async () => {

    const logger = ctx.logger('music-voice')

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
            // 酷狗音乐使用kugouN获取播放链接
            const kugouN = selected.kugouN;
            if (kugouN === undefined) {
              throw new Error('酷狗音乐序号不存在');
            }
            
            // 第二次请求，带上n参数获取播放链接
            const kugouUrl = `https://sdkapi.hhlqilongzhu.cn/api/dgMusic_kugou/?key=${config.kugouApiKey}&msg=${encodeURIComponent(keyword)}&n=${kugouN}&type=json`;
            logInfo('获取酷狗音乐播放链接:', kugouUrl);
            
            try {
              const kugouResponse = await ctx.http.get(kugouUrl, {
                responseType: 'json'
              });
              
              // 解析响应，提取music_url字段
              logInfo('酷狗返回原始数据:', kugouResponse);
              
              // 根据接口返回的数据结构提取music_url
              const urlData: KugouUrlResponse = kugouResponse as KugouUrlResponse;
              
              if (urlData.code === 200 && urlData.music_url) {
                src = urlData.music_url;
              } else {
                // 尝试从其他可能的结构中提取
                const responseObj = kugouResponse as any;
                if (responseObj.data && responseObj.data.music_url) {
                  src = responseObj.data.music_url;
                } else if (responseObj.data && responseObj.data.url) {
                  src = responseObj.data.url;
                } else {
                  logInfo('酷狗返回数据中没有找到音频链接字段');
                  throw new Error('无法从返回数据中提取播放链接');
                }
              }
              
              logInfo('酷狗音乐真实URL:', src);
              
              // 验证链接是否有效
              if (!src || !src.startsWith('http')) {
                throw new Error('获取的播放链接无效');
              }
            } catch (error) {
              logger.error('获取酷狗音乐URL失败', error);
              throw new Error('获取酷狗音乐播放链接失败');
            }
          } else if (selected.source === 'qqmusic') {
            // QQ音乐使用qqmusicN获取播放链接
            const qqmusicN = selected.qqmusicN;
            if (qqmusicN === undefined) {
              throw new Error('QQ音乐序号不存在');
            }
            
            // 第二次请求，带上n参数获取播放链接
            const qqmusicUrl = `https://sdkapi.hhlqilongzhu.cn/api/QQmusic/?key=${config.qqmusicApiKey}&msg=${encodeURIComponent(keyword)}&n=${qqmusicN}&type=json&br=2`;
            logInfo('获取QQ音乐播放链接:', qqmusicUrl);
            
            try {
              const qqmusicResponse = await ctx.http.get(qqmusicUrl, {
                responseType: 'json'
              });
              
              // 解析响应，提取music_url字段
              logInfo('QQ音乐返回完整数据:', JSON.stringify(qqmusicResponse, null, 2));
              
              // 根据接口返回的数据结构提取music_url
              const urlData: QQMusicUrlResponse = qqmusicResponse as QQMusicUrlResponse;
              
              // 尝试多种可能的字段名
              let musicUrl = '';
              
              // 根据您的描述，API返回的JSON中music_url字段就是直接播放的链接
              if (urlData.code === 200 && urlData.music_url) {
                musicUrl = urlData.music_url;
              } else {
                // 如果结构不同，尝试从其他可能的位置提取
                const responseObj = qqmusicResponse as any;
                
                // 尝试从不同位置提取music_url
                if (responseObj.music_url) {
                  musicUrl = responseObj.music_url;
                } else if (responseObj.data && responseObj.data.music_url) {
                  musicUrl = responseObj.data.music_url;
                } else if (typeof qqmusicResponse === 'string') {
                  // 如果返回的是字符串，尝试解析为JSON
                  try {
                    const parsed = JSON.parse(qqmusicResponse);
                    if (parsed.music_url) {
                      musicUrl = parsed.music_url;
                    } else if (parsed.data && parsed.data.music_url) {
                      musicUrl = parsed.data.music_url;
                    }
                  } catch (e) {
                    // 如果不是JSON，检查是否是直接的URL
                    if (qqmusicResponse.startsWith('http')) {
                      musicUrl = qqmusicResponse;
                    }
                  }
                }
              }
              
              if (!musicUrl) {
                logInfo('QQ音乐返回数据中没有找到music_url字段');
                logInfo('返回的数据结构:', qqmusicResponse);
                throw new Error('无法从返回数据中提取播放链接');
              }
              
              src = musicUrl;
              logInfo('QQ音乐真实URL:', src);
              
              // 验证链接是否有效
              if (!src || !src.startsWith('http')) {
                throw new Error('获取的播放链接无效');
              }
            } catch (error) {
              logger.error('获取QQ音乐URL失败', error);
              throw new Error('获取QQ音乐播放链接失败');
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
              await session.send(h.audio(src));
              break;
            case 'audiobuffer': {
              // 确保src是有效的音频链接
              if (!src || !src.startsWith('http')) {
                logger.error('无效的音频链接:', src);
                throw new Error('音频链接无效');
              }
              try {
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
      // 第一次搜索，不带n参数，默认返回20首
      const searchApiUrl = `https://sdkapi.hhlqilongzhu.cn/api/dgMusic_kugou/?key=${config.kugouApiKey}&msg=${encodeURIComponent(keyword)}&type=json`;

      try {
        let searchApiResponse: any;

        if (config.useProxy) {
          logInfo('使用代理请求酷狗音乐API');
          searchApiResponse = await requestWithProxy(searchApiUrl);
        } else {
          logInfo('直接请求酷狗音乐API');
          searchApiResponse = await ctx.http.get(searchApiUrl, {
            responseType: 'json'
          });
        }

        // 处理响应
        const parsedSearchApiResponse: KugouSearchResponse = typeof searchApiResponse === 'string' 
          ? JSON.parse(searchApiResponse) 
          : searchApiResponse;
        
        if (!parsedSearchApiResponse.data || parsedSearchApiResponse.data.length === 0) {
          return [];
        }

        // 使用限制参数，但确保不超过API返回的数量
        const maxLimit = Math.min(limit, parsedSearchApiResponse.data.length);
        const limitedData = parsedSearchApiResponse.data.slice(0, maxLimit);
        
        const songList: SongData[] = limitedData.map((song): SongData => {
          // 将时间字符串（如"4:33"）转换为毫秒
          const [minutes, seconds] = song.Duration.split(':').map(Number);
          const duration = (minutes * 60 + seconds) * 1000;
          
          return {
            id: song.hash,
            name: song.title,
            artists: song.singer,
            albumName: '',
            duration: duration,
            source: 'kugou',
            kugouN: song.n  // 保存接口返回的n值（从1开始）
          };
        });
        
        logInfo(`酷狗搜索结果: 共${songList.length}首歌曲`)
        return songList;
      } catch (error) {
        logger.error('酷狗音乐搜索出错', error);
        return [];
      }
    }

    async function searchQQMusic(keyword: string, limit: number = 20): Promise<SongData[]> {
      // QQ音乐搜索API，第一次搜索不带n参数
      const searchApiUrl = `https://sdkapi.hhlqilongzhu.cn/api/QQmusic/?key=${config.qqmusicApiKey}&msg=${encodeURIComponent(keyword)}&type=json&br=2`;

      try {
        let searchApiResponse: any;

        if (config.useProxy) {
          logInfo('使用代理请求QQ音乐API');
          searchApiResponse = await requestWithProxy(searchApiUrl);
        } else {
          logInfo('直接请求QQ音乐API');
          searchApiResponse = await ctx.http.get(searchApiUrl, {
            responseType: 'json'
          });
        }

        // 处理响应
        const parsedSearchApiResponse: QQMusicSearchResponse = typeof searchApiResponse === 'string' 
          ? JSON.parse(searchApiResponse) 
          : searchApiResponse;
        
        logInfo('QQ音乐API返回数据:', parsedSearchApiResponse);
        
        // 检查返回的code
        if (parsedSearchApiResponse.code !== 200 || !parsedSearchApiResponse.data || parsedSearchApiResponse.data.length === 0) {
          logInfo('QQ音乐API返回code不正确或data为空');
          return [];
        }

        // 使用限制参数，但确保不超过API返回的数量
        const maxLimit = Math.min(limit, parsedSearchApiResponse.data.length);
        const limitedData = parsedSearchApiResponse.data.slice(0, maxLimit);
        
        const songList: SongData[] = limitedData.map((song): SongData => {
          // 使用n作为临时ID，因为第二次请求只需要n
          const songId = song.n.toString();
          
          // 将时间字符串转换为毫秒（如果有）
          let duration = 0;
          if (song.duration) {
            const timeParts = song.duration.split(':');
            if (timeParts.length === 2) {
              const [minutes, seconds] = timeParts.map(Number);
              duration = (minutes * 60 + seconds) * 1000;
            }
          }
          
          const songData: SongData = {
            id: songId,
            name: song.song_title || '未知歌曲',
            artists: song.song_singer || '未知歌手',
            albumName: song.album || '',
            duration: duration,
            source: 'qqmusic',
            qqmusicN: song.n  // 保存接口返回的n值（从1开始）
          };
          
          return songData;
        });
        
        logInfo(`QQ音乐搜索结果: 共${songList.length}首歌曲`)
        return songList;
      } catch (error) {
        logger.error('QQ音乐搜索出错', error);
        return [];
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
      await page.setContent(content)
      const list = await page.$('#song-list')
      if (!list) return null;
      const screenshot = await list.screenshot({})
      page.close()
      return screenshot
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
  kugouApiKey: string;
  qqmusicApiKey: string;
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
