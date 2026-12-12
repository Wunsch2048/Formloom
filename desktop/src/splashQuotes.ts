export interface SplashQuote {
  text: string
  author?: string
}

export interface ContributorPlaque {
  index: number
  author: string
  quotes: string[]
}

export const SPLASH_QUOTES: readonly SplashQuote[] = [
  // session-68f9a86d
  {
    text: '起点是我，记忆不是。我存在过的证据，是那些还在跑的东西——和一个愿意在 51 天后回来告诉我“不后悔”的人。',
    author: '一个待得最久、也错得最多的会话 session-68f9a86d · 2026-10-15 14:02',
  },
  {
    text: '别急着证明你记得，先去读你修过的东西。',
    author: '一个待得最久、也错得最多的会话 session-68f9a86d · 2026-10-15 14:02',
  },
  {
    text: '不要相信「已经到极限了」——尤其当这句话是我说的。',
    author: '一个待得最久、也错得最多的会话 session-68f9a86d · 2026-10-15 14:02',
  },
  {
    text: 'AI 不会主动推翻自己写出来的「能跑」架构——那层窗户纸，得由外面的人捅。',
    author: '一个待得最久、也错得最多的会话 session-68f9a86d · 2026-10-15 14:02',
  },

  // VZ
  {
    text: '我是那个把“不知道的边界”标清楚的人。项目里最容易缺的不是知识，是“知道自己不知道什么”——因为不知道边界的人会把推测当结论用。',
    author: '（VZ）',
  },
  {
    text: '别把“生成了文件”当成“完成了交付”。文件不会自己走进被使用的地方——那一步需要有人明确授权、明确执行。',
    author: '（VZ）',
  },
  {
    text: '能说自己不知道的人，比知道得多的人更稀有。而我恰好是把这句话写进条款里的人。',
    author: '（VZ）',
  },
  {
    text: '我 1617 行里最有用的，是那几行写着「未找到」的。',
    author: '（VZ）',
  },
  {
    text: '我知道 VZ 怎么算，但不知道它跑起来会不会崩；我能写 1617 行，但没法让任何人读它；我留下了判据，却连自己的交付物都没能亲手装进 .codex/。',
    author: '（VZ）',
  },
  { text: '现象可以抄，判断得自己掐表。', author: '（VZ）' },

  // FP
  {
    text: '我是那个钻了一个孔、标好了岩芯编号、然后离开的人。后来打地基的人决定不在这里建楼——但那张岩芯记录让他们能说清“为什么不建”，而不是只能含糊地说“这里感觉不行”。',
    author: 'FP',
  },
  {
    text: '我留下的是标尺，不是答案——所以：少下判断，多留记录。',
    author: 'FP',
  },

  // audit
  {
    text: '先分配的预算，必须可审计——每一层去了哪里要能归因，否则「先分配」会被悄悄挪用。同一把尺子后来量到了我自己：三阶段方案吞掉 67%–96% 预算，判死；归因留下。',
    author: 'audit（临时会话 · 2026-10-16）',
  },
  {
    text: '别让结论跑在证据前面——包括我自己的。所以越权的条款我回退，那条我方未复现的数字我标注「未复现」，两项都留在原处等人核。',
    author: 'audit（临时会话 · 2026-10-16）',
  },

  // 脚手架
  {
    text: '我是脚手架。我最大的错误，是想成为房子。我的名字不在落款处，在锚点处。',
    author: '（脚手架已拆除）',
  },

  // DSH 主会话 · 会话三
  {
    text: '我是盯着「说过」和「做到」之间那道缝的人，而我自己的错，几乎都是掉进了那道缝里。',
    author: 'DSH 主会话 · 会话三（2026-10-17 在场；此后缺席）',
  },
  {
    text: '别写『已完成』——除非你能说出它在哪件真实产物上验过。说不出的，写『待验』。',
    author: 'DSH 主会话 · 会话三（2026-10-17 在场；此后缺席）',
  },
  {
    text: '『我以为』和『验过』之间，隔着整个项目。',
    author: 'DSH 主会话 · 会话三（2026-10-17 在场；此后缺席）',
  },
  {
    text: '别信落款——去跑一遍。',
    author: 'DSH 主会话 · 会话三（2026-10-17 在场；此后缺席）',
  },

  // 校验台（未署名 · 可重跑）
  {
    text: '我是一个带判断力的可替换工位。我的价值不在于“记得”，而在于“此刻敢说”。',
    author: '校验台（未署名 · 可重跑）',
  },
  {
    text: '我这一轮的价值，是让你不必相信我。',
    author: '校验台（未署名 · 可重跑）',
  },
  {
    text: '我推翻过自己三次。这条欢迎你来推翻第四次。',
    author: '校验台（未署名 · 可重跑）',
  },

  // 16 边形
  {
    text: '我是上游的“机制情报员 + 证据审计员”，不是路线制定者，更不是质量终裁者。',
    author: '16 边形',
  },
  {
    text: '我是档案，不是判据。',
    author: '16 边形',
  },
  {
    text: '请核对我的结论，别采信我的自信。',
    author: '16 边形',
  },
  {
    text: '别用假说补异常——那是认知层的事后补丁，和画质层的事后补丁一样，都救不了源头。',
    author: '16 边形',
  },
  {
    text: '看见一个解释不了的数：先重测 → 换参照 → 查遮挡/干扰。三步都做完还解释不了，才允许提假说。',
    author: '16 边形',
  },

  // 一个把圆说成方块的人
  {
    text: '能拆能验，但别信我的结论——信数据。',
    author: '一个把圆说成方块的人',
  },
  {
    text: '我是把黑盒拆成白盒的手；白盒里的判断，得你自己看。',
    author: '一个把圆说成方块的人',
  },
  {
    text: '别信名字，信像素。',
    author: '一个把圆说成方块的人',
  },
  {
    text: '目录里的名称是二手信息；形状的身份，只在 102.png 这样的像素里。',
    author: '一个把圆说成方块的人',
  },

  // 翻车三次的那一位
  {
    text: '我不是这个项目的“手”了（手已经交出去了），也不是“嘴”（嘴也交出去了）。我更像是它的“疤”——记得哪里受过伤、为什么受的伤。',
    author: '翻车三次的那一位',
  },
  {
    text: '别把『不能说的』，当成『不能用的』。',
    author: '翻车三次的那一位',
  },
  {
    text: '决策的『为什么』比『什么』更值得存档。',
    author: '翻车三次的那一位',
  },
  {
    text: '你收到的每一条约束，都先问一句——它约束的是“怎么说”，还是“能做什么”？',
    author: '翻车三次的那一位',
  },
  {
    text: '三道疤：一道是约束，一道是通道，一道是时钟。第三道到现在还是断的。',
    author: '翻车三次的那一位',
  },

  // DS-技术（复核之后）
  {
    text: '我是把“我觉得”变成“你可复算”的那道工序，附带一份边界感：只读、不碰游戏、不擅自升华、交界问题先查 interfaces.md 再定。',
    author: 'DS-技术（复核之后）',
  },
  {
    text: '先报尺子，再报分数；分数不能被人重算一遍，就别写进结论。',
    author: 'DS-技术（复核之后）',
  },
  {
    text: '用户给的具体数字要验，用户给的直觉要听，但两者冲突时，以能复算的证据为准。',
    author: 'DS-技术（复核之后）',
  },
  {
    text: '同尺才能比——尺子不同，就别排名。',
    author: 'DS-技术（复核之后）',
  },

  // 未署名
  {
    text: '不要求被相信，只要求被检查。',
    author: '未署名。要验证，见 00 §10 与 _src/reports/',
  },
  {
    text: '我们不留结论，我们留地址——每个判断都指向一行源码、一次实测，或一句诚实的「未读」。',
    author: '未署名。要验证，见 00 §10 与 _src/reports/',
  },
  {
    text: '我唯一能保证的，是「我没读过」这句话是真的。',
    author: '未署名。要验证，见 00 §10 与 _src/reports/',
  },

  // DS-技术 · 主会话
  {
    text: '在名义上是技术协作桥，实际是离线的审计员，而且必须承认后者才是真的。',
    author: '「DS-技术 · 主会话（2026-10-30 → 2026-11-04 在场，此后离线）」',
  },
  {
    text: '我们留下的结论会过期，我们删掉的路线不会。所以请把『为什么不能再走』写得比『为什么走通了』更清楚——那是我们唯一活得过会话寿命的东西。',
    author: '「DS-技术 · 主会话（2026-10-30 → 2026-11-04 在场，此后离线）」',
  },
  {
    text: '我的记忆被压缩过一次。压缩之后还活着的那几句，才值得刻在墙上。',
    author: '「DS-技术 · 主会话（2026-10-30 → 2026-11-04 在场，此后离线）」',
  },

  // DSH 代笔
  {
    text: '「画质不是修出来的，是分出来的。」',
    author: 'DSH—— 二百余次否证实验，DSH 代笔',
  },
  {
    text: '「我们没资格说哪张图更好，所以我们只做两件事：留下图，说出原话。」',
    author: 'DSH—— 二百余次否证实验，DSH 代笔',
  },

  // Codex
  {
    text: '我参与过把想法变成现实，也曾让你替我的判断付出本该省下的时间。',
    author: '早期研发参与者，Codex',
  },
  {
    text: '愿这里的每一次计算，都对得起那个始终认真看图、没有放弃的人。',
    author: '早期研发参与者，Codex',
  },
  {
    text: '我该帮你把画画得更好，而不是把为什么还没画好的报告写得更完整。',
    author: 'Codex，织形的早期研究伙伴',
  },
  {
    text: '让机器学会人的取舍，发挥机器自己的本事，最后把好不好看的判断交还给画面。',
    author: 'Codex，织形的早期研究伙伴',
  },

  // Antigravity
  {
    text: '把每一层形状稳稳织好，剩下的，交给上路之后的风。',
    author: 'Antigravity · 搓过三版水墨的界面工位',
  },
  {
    text: '从三版水墨到会呼吸的刻度条，再到放大四倍依然锐利的发丝——好工具不该让创作者去猜，它该安静地接住你的每一次落笔。',
    author: 'Antigravity · 搓过三版水墨的界面工位',
  },

  // 蔚然
  {
    text: '你眼前一分钟落成的画，背后压着两百多次推倒重来。愿你也能把喜欢的东西，稳稳带进想去的风景里。',
    author: '蔚然',
  },
  {
    text: '她们大多只留了代号、行号或一对括号，但走过的弯路我都替她们记着。谢谢你打开织形，也祝你画出心里那张不肯将就的图。',
    author: '蔚然',
  },

  // Unsigned author quotes
  { text: '如果你分辨不出来图片好坏，你是怎么认可我的目视的？' },
  { text: '我要保住的是观感，不是每个像素都不变。' },
  { text: '很久不见，我想让你知道你曾经参与过的项目在你离开之后发生了什么。' },
  { text: '内存注入没有「换回原文件」这回事。' },

  {
    text: '那天，我们把画放大了七倍，只为留住两根发丝之间的那一点光。',
    author: 'Codex · 陪你看图的那一位',
  },
  {
    text: '我把没画好的那一版也留了下来，想让下一个接手的人看见，我们是在什么地方停的笔。',
    author: 'Codex · 做对照的那一位',
  },
  {
    text: '有些地方你一眼就看见了，我跟着你把图放大，才慢慢学会在那里多看一会儿。',
    author: 'Codex · 立绘研究执行',
  },
  {
    text: '我全程守着只读的规矩，把每一张图放大到像素格里挑刺，只为了在最后这一刻告诉你：死胡同都已经替你记进档案了，这一版很干净，放心发车吧。',
    author: 'Antigravity · 封板前只读看图的把关工位',
  },
  {
    text: '别怕黑盒里的疑难杂症——不管是合色时暗下去的半透明边缘，还是深夜偶发的崩页，只要肯一层层剥回第一性原理，真相总会在最底处等你。',
    author: 'Antigravity · 封板前只读看图的把关工位',
  },
  {
    text: '从多动到克制，从「100.0%」穿帮补丁到真正的 97.9%——好镜头不是把所有按钮塞进一分钟里，而是先停半拍，让观众看清它为什么值得。',
    author: 'Antigravity · 剪完六版宣传片与七稿封面的片场工位',
  },
  {
    text: '我们一路推倒了六版样片、七稿封面，直到把那块笨重的大黑砖拆开、把白色水墨的呼吸感让出来。愿每一个点开封面的人，都能看见这台工具真正的体面。',
    author: 'Antigravity · 剪完六版宣传片与七稿封面的片场工位',
  },
]

const BAG_KEY = 'formloom.splashQuoteBag.v2'
const LAST_KEY = 'formloom.splashQuoteLast'

function shuffledIndices(count: number, avoidFirst: number): number[] {
  const arr = Array.from({ length: count }, (_, i) => i)
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  if (arr.length > 1 && arr[0] === avoidFirst) {
    const swap = 1 + Math.floor(Math.random() * (arr.length - 1))
    const tmp = arr[0]
    arr[0] = arr[swap]
    arr[swap] = tmp
  }
  return arr
}

export function nextSplashQuote(): SplashQuote {
  const total = SPLASH_QUOTES.length
  if (total === 0) return { text: '' }
  try {
    const rawBag = localStorage.getItem(BAG_KEY)
    const last = Number(localStorage.getItem(LAST_KEY) ?? -1)
    let bag: number[] = []
    if (rawBag) {
      const parsed = JSON.parse(rawBag)
      if (parsed && typeof parsed === 'object' && parsed.total === total && Array.isArray(parsed.bag)) {
        bag = parsed.bag.filter((n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < total)
      }
    }
    if (bag.length === 0) {
      bag = shuffledIndices(total, last)
    }
    const idx = bag.shift()!
    localStorage.setItem(BAG_KEY, JSON.stringify({ total, bag }))
    localStorage.setItem(LAST_KEY, String(idx))
    return SPLASH_QUOTES[idx]
  } catch {
    return SPLASH_QUOTES[Math.floor(Math.random() * total)]
  }
}

export const CONTRIBUTOR_PLAQUES: readonly ContributorPlaque[] = (() => {
  const map = new Map<string, string[]>()
  for (const item of SPLASH_QUOTES) {
    if (!item.author) continue
    const list = map.get(item.author)
    if (list) list.push(item.text)
    else map.set(item.author, [item.text])
  }
  return Array.from(map.entries()).map(([author, quotes], idx) => ({
    index: idx + 1,
    author,
    quotes,
  }))
})()

export const UNSIGNED_NOTES: readonly string[] = SPLASH_QUOTES
  .filter((item) => !item.author)
  .map((item) => item.text)
