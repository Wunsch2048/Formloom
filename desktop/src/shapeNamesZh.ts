import { useEffect, useState } from 'react'
import { api } from './api'

const BASE_ZH: Record<string, string> = {
  'Abstract Branch': '抽象枝条',
  'Abstract Flame': '抽象火焰',
  'Abstract Frame': '抽象边框',
  'Abstract Hook': '抽象弯钩',
  'Abstract Pattern': '抽象纹样',
  'Abstract Pattern Circle': '圆形抽象纹样',
  'Abstract Tear': '抽象裂痕',
  'Abstract Tribal Feather': '部落羽纹',
  'Abstract Tribal Pattern': '抽象部落纹',
  'Abstract lightning bolt': '抽象闪电',
  'Airbrush Splat': '喷枪飞溅',
  'Angled flower': '斜角花朵',
  'Angled spiral': '折角螺旋',
  'Arc': '圆弧',
  'Arrow tip': '箭头尖端',
  'Artistic Pattern': '艺术纹样',
  'Barbed wire': '铁丝网',
  'Bean': '豆形',
  'Bit burst': '像素放射',
  'Blob Cluster': '液滴簇',
  'Blured Circle': '柔焦圆形',
  'Blured Solid Circle': '柔焦实心圆',
  'Bracket': '括号形',
  'Broken Bottle': '碎瓶纹',
  'Brush Splat': '笔刷飞溅',
  'Brush Stroke': '笔触',
  'Brush stroke': '笔触',
  'Chair': '折角阶梯',
  'Checkerboard': '棋盘格',
  'Checkerboard Pattern': '棋盘格纹',
  'Checkerboard horizontal bar': '横向棋盘格条',
  'Checkered flag': '格子旗',
  'Chipping paint': '剥落漆痕',
  'Circle': '圆形',
  'Circle Gradient IN': '内渐变圆',
  'Circle frame': '圆环框',
  'Claws Drawing': '爪痕',
  'Clover leaf': '四叶草',
  'Clustered Loops': '叠环簇',
  'Crab Claw Patterb': '蟹钳纹',
  'Crescent': '新月',
  'Curved Burst': '弧形放射',
  'Curved Hook': '弧形钩',
  'Curved Sweep': '弧形扫尾',
  'Curved Swirl': '弧形旋涡',
  'Curved Tribal Pattern': '弧形部落纹',
  'Curved Tribal Wave Pattern': '弧形部落波浪纹',
  'Curved crescent': '弯月',
  'Curved line': '弧线',
  'Curved rectangle': '弧形矩形',
  'Curved scroll': '卷草纹',
  'Curved step': '弧形阶梯',
  'Curved triangle': '弧边三角',
  'Curved wave': '弧形波浪',
  'Cut square': '切角方形',
  'Cut square frame': '切角方框',
  'Deko': '装饰纹',
  'Details Pattern': '细节装饰纹',
  'Diagonal Wedge': '斜楔形',
  'Diagonal slash': '斜杠',
  'Diagonal stripes': '斜条纹',
  'Diagonal tires': '斜胎印',
  'Diamond stack': '叠菱形',
  'Digital Tear': '数码撕裂',
  'Dot trail': '圆点拖尾',
  'Dragon Back': '龙脊纹',
  'Driver logo': '车手徽标',
  'Earth globe': '地球仪',
  'Egg': '蛋形',
  'Fading horizontal bar': '渐隐横条',
  'Falling bars': '阶梯竖条',
  'Fan': '扇形',
  'Fang': '尖牙',
  'Fern': '蕨叶',
  'Five point star': '五角星',
  'Flame Trail': '火焰拖尾',
  'Flame With Face': '鬼面火焰',
  'Flattened quater circle': '扁四分之一圆',
  'Flower eight petals': '八瓣花',
  'Flower five petals': '五瓣花',
  'Flower four petals': '四瓣花',
  'Flower six petals': '六瓣花',
  'Flying Eagle Pattern': '飞鹰纹',
  'Forza logo': 'Forza 徽标',
  'Fuel can': '油桶',
  'Futuristic Pattern': '未来科技纹',
  'Garlic': '瓣状球形',
  'Gear shift': '挡位图',
  'Gradient Abstract Branch': '渐变抽象枝条',
  'Gradient Abstract Pattern': '渐变抽象纹样',
  'Gradient Abstract Pattern Circle': '渐变圆形抽象纹',
  'Gradient Abstract Shape': '渐变抽象图形',
  'Gradient Curved S': '渐变 S 形曲线',
  'Gradient Curved Sweep': '渐变弧形扫尾',
  'Gradient Curved Swirl': '渐变弧形旋涡',
  'Gradient Details Pattern': '渐变细节纹',
  'Gradient Ellipse': '渐变椭圆',
  'Gradient Pattern': '渐变纹样',
  'Gradient Radial Circle': '径向渐变圆',
  'Gradient Seven Hook': '渐变七字钩',
  'Gradient Square Radial': '径向渐变方形',
  'Gradient Swooping Wave': '渐变俯冲波浪',
  'Gradient Trapezoid': '渐变梯形',
  'Gradient Triangle Shape': '渐变三角形',
  'Gradient Vertical Stripes': '渐变竖条纹',
  'Gradient bullet': '渐变子弹形',
  'Gradient circle 1 IN': '内渐变圆 1',
  'Gradient circle 1 OUT': '外渐变圆 1',
  'Gradient circle 2 OUT': '外渐变圆 2',
  'Gradient circle 3 OUT': '外渐变圆 3',
  'Gradient circle IN': '内渐变圆',
  'Gradient circle NS': '上下渐变圆',
  'Gradient crescent': '渐变新月',
  'Gradient diamond': '渐变菱形',
  'Gradient five point star IN': '内渐变五角星',
  'Gradient five point star OUT': '外渐变五角星',
  'Gradient flag': '渐变旗帜',
  'Gradient flame': '渐变火焰',
  'Gradient half circle 1 IN': '内渐变半圆 1',
  'Gradient half circle 1 OUT': '外渐变半圆 1',
  'Gradient half circle 2 OUT': '外渐变半圆 2',
  'Gradient lightning bolt': '渐变闪电',
  'Gradient lines horizontal': '渐变横线',
  'Gradient quarter circle 1 IN': '内渐变四分之一圆 1',
  'Gradient quarter circle 1 OUT': '外渐变四分之一圆 1',
  'Gradient quarter circle 2 OUT': '外渐变四分之一圆 2',
  'Gradient right arrow': '渐变右箭头',
  'Gradient sixteen point star': '渐变十六角星',
  'Gradient smoke': '渐变烟雾',
  'Gradient square 1 OUT': '外渐变方形 1',
  'Gradient square 2 OUT': '外渐变方形 2',
  'Gradient square NE': '右上渐变方形',
  'Gradient square NS': '上下渐变方形',
  'Gradient square SW': '左下渐变方形',
  'Gradient square vertical': '纵向渐变方形',
  'Gradient stripes': '渐变条纹',
  'Gradient triangle EW': '左右渐变三角',
  'Gradient triangle WE': '右左渐变三角',
  'Gradient twelve point star': '渐变十二角星',
  'Gradient vertical stripe 1 EW': '左右渐变竖条 1',
  'Gradient vertical stripe 1 IN': '内渐变竖条 1',
  'Gradient vertical stripe 2 EW': '左右渐变竖条 2',
  'Gradient worm': '渐变虫纹',
  'Grass Pattern': '草丛纹',
  'Great tree': '大树',
  'Grid': '网格',
  'Grid pattern': '网格纹',
  'Hair': '发丝纹',
  'Half Circle Gradient IN': '内渐变半圆',
  'Half circle': '半圆',
  'Half circle frame': '半圆框',
  'Half crescent': '半月牙',
  'Handdrawn Squares': '手绘方块',
  'Hexagon': '六边形',
  'Hexagon frame': '六边框架',
  'Hexagonal pattern': '六边形蜂窝纹',
  'Hook': '弯钩',
  'Horizontal Flame': '横向火焰',
  'Horizontal bar diagonal stripes': '横条斜纹',
  'Horizontal bar stars': '横条星纹',
  'Horizontal halftone bar': '横向半调点条',
  'Horizontal split square': '横向分割方形',
  'Horizontal split triangle': '横向分割三角',
  'Horizontal stacked circles': '横向叠圆',
  'Hourglass': '沙漏',
  'Hurricane': '飓风旋涡',
  'Interlacing pattern': '交织纹',
  'Interlocking Puzzle Pattern': '拼图咬合纹',
  'Leaf': '树叶',
  'Lemon': '柠檬形',
  'Lightning': '雷电',
  'Lightning bolt': '闪电',
  'Liquid Mark': '液体痕迹',
  'Liquid mark': '液体痕迹',
  'Metal pattern': '金属网纹',
  'Octagon': '八边形',
  'Octagon frame': '八边框架',
  'Oval frame': '椭圆框',
  'Paint Splat': '油漆飞溅',
  'Paint splash': '油漆泼溅',
  'Pallete': '调色板',
  'Palm tree': '棕榈树',
  'Partial Tear': '局部撕裂',
  'Pentagon': '五边形',
  'Pentagon frame': '五边框架',
  'Pentagon star': '五角星徽',
  'Petals': '花瓣',
  'Pill': '胶囊形',
  'Pine tree': '松树',
  'Quarter Circle': '四分之一圆',
  'Quarter Circle Gradient IN': '内渐变四分之一圆',
  'Quarter circle': '四分之一圆',
  'Race track': '赛道',
  'Race track Turn': '赛道弯道',
  'Radial Burst': '放射光芒',
  'Radiar burst': '放射光芒',
  'Radiating spokes': '放射辐条',
  'Rang': '回旋镖',
  'Rectangle': '矩形',
  'Rectangle frame': '矩形框',
  'Reverse Half Circle Gradient IN': '反向内渐变半圆',
  'Right triangle': '直角三角形',
  'Right triangle frame': '直角三角框',
  'Rising Sun Pattern': '旭日放射纹',
  'Rounded square': '圆角方形',
  'Rounded triangle': '圆角三角',
  'Scrollwork Pattern': '卷草花纹',
  'Serrated Tribal Blade': '锯齿部落刃',
  'Seven Hook': '七字钩',
  'Sharp arc': '锐利圆弧',
  'Shield': '盾牌',
  'Smooth Flame': '平滑火焰',
  'Snowflake': '雪花',
  'Soft star': '圆角星',
  'Soft star frame': '圆角星框',
  'Soft triangle': '柔角三角',
  'Soft triangle frame': '柔角三角框',
  'Speedometer': '速度表',
  'Spine': '脊骨纹',
  'Spiral burst': '螺旋放射',
  'Spiral lightning': '螺旋闪电',
  'Split bracket': '分割括号',
  'Split curved bracket': '分割弧括号',
  'Split horizontal line': '分割横线',
  'Square': '方形',
  'Square frame': '方框',
  'Square trail': '方块拖尾',
  'Squares Pattern': '方块阵纹',
  'Squares With Opacity': '渐变透明方块阵',
  'Stack': '堆叠条',
  'Star frame': '星形框',
  'Steering wheel': '方向盘',
  'Stopwatch': '秒表',
  'Stretched rectangle': '细长矩形',
  'Stripe': '条纹',
  'Sun': '太阳',
  'Swooping Wave': '俯冲波浪',
  'Swoosh': '疾风弧尾',
  'Symetric Tribal Pattern': '对称部落纹',
  'Tear': '撕裂痕',
  'Teardrop': '水滴',
  'Ten point star': '十角星',
  'Tire track': '轮胎印',
  'Tooth': '尖齿',
  'Tounge': '舌形',
  'Trail circles': '拖尾圆点',
  'Trail mixed': '混合拖尾',
  'Trail squares': '拖尾方块',
  'Triangle': '三角形',
  'Triangle frame': '三角框',
  'Triangle tip': '三角尖端',
  'Tribal Swan Pattern': '部落天鹅纹',
  'Tribal Wave Pattern': '部落波浪纹',
  'Up arrow': '上箭头',
  'Uroborus': '衔尾蛇环',
  'Vertical Flame': '纵向火焰',
  'Vertical Partial Tear': '纵向局部撕裂',
  'Vertical Stripe Gradient IN': '内渐变竖条',
  'Vertical bar circles': '竖排圆点条',
  'Vertical bar squares': '竖排方块条',
  'Vertical burned curtains': '纵向灼痕帘',
  'Vertical diagonal split rectangle': '斜切竖矩形',
  'Vertical line': '竖线',
  'Vertical split square': '纵向分割方形',
  'Vertical stripes': '竖条纹',
  'Water drop': '水滴',
  'Wave': '波浪',
  'Wave pattern': '波浪纹',
  'Waves': '多层波浪',
  'Wavy vertical stripes': '波浪竖条纹',
  'White flag': '白旗',
  'Wide Half Circle Gradient IN': '宽内渐变半圆',
  'Wind': '疾风纹',
  'Worm': '蠕虫曲线',
  'Xylophone': '琴键条',
}

export const PIN_FALLBACK_ZH: Record<number, string> = {
  101: '方形',
  102: '圆形',
  103: '三角形',
  104: '直角三角形',
  112: '圆环框',
  128: '水滴',
  129: '半月牙',
  130: '四分之一圆',
  136: '圆弧',
  137: '弯月',
  138: '内凹角',
  228: '柔焦圆形',
}

const GLYPH_MAP: Record<string, string> = {
  'exclamation mark': '感叹号 !',
  'question mark': '问号 ?',
  'ampersand': '与号 &',
  'percent': '百分号 %',
  'dollar': '美元符 $',
  'hash': '井号 #',
  'at': '@ 符号',
  'plus': '加号 +',
  'minus': '减号 -',
  'colon': '冒号 :',
  'semicolon': '分号 ;',
  'comma': '逗号 ,',
  'period': '句点 .',
  'slash': '斜杠 /',
  'apostrophe': '撇号',
  'quote': '引号',
}

export function translateShapeName(raw: string): string {
  if (!raw) return ''
  if (BASE_ZH[raw]) return BASE_ZH[raw]

  // Font glyphs: e.g. "Arial uppercase A", "Magneto lowercase g"
  const letter = raw.match(/^([A-Za-z0-9]+)\s+(uppercase|lowercase)\s+(.+)$/i)
  if (letter) {
    const [, font, kind, glyph] = letter
    const caseZh = kind.toLowerCase() === 'uppercase' ? '大写' : '小写'
    const glyphZh = GLYPH_MAP[glyph.toLowerCase()] || glyph
    return `${font} ${caseZh} ${glyphZh}`
  }

  // Numbered graphic shapes: e.g. "Tear 12", "Paint Splat 4"
  const numbered = raw.match(/^(.+?)\s+(\d+)$/)
  if (numbered) {
    const base = BASE_ZH[numbered[1]]
    if (base) return `${base} ${numbered[2]}`
  }

  return raw
}

const catalogZh = new Map<number, string>(
  Object.entries(PIN_FALLBACK_ZH).map(([k, v]) => [Number(k), v]),
)

let catalogVersion = 0
let catalogLoadPromise: Promise<void> | null = null
const catalogListeners = new Set<() => void>()

function emitCatalogUpdate() {
  catalogVersion += 1
  for (const fn of catalogListeners) fn()
}

export function registerShapeCatalog(items: { id: number; name: string }[]) {
  let changed = false
  for (const item of items) {
    const next = translateShapeName(item.name)
    if (catalogZh.get(item.id) !== next) {
      catalogZh.set(item.id, next)
      changed = true
    }
  }
  if (changed) emitCatalogUpdate()
}

export function ensureShapeCatalogLoaded(): Promise<void> {
  if (catalogZh.size >= 1000) return Promise.resolve()
  if (catalogLoadPromise) return catalogLoadPromise
  catalogLoadPromise = api('/editor/documents/shapes')
    .then((res) => {
      if (Array.isArray(res?.items) && res.items.length) {
        registerShapeCatalog(res.items)
      }
      if (catalogZh.size < 1000) {
        catalogLoadPromise = null
      }
    })
    .catch(() => {
      // Allow retry later if backend wasn't ready yet
      catalogLoadPromise = null
    })
  return catalogLoadPromise
}

export function useShapeCatalogVersion(): number {
  const [ver, setVer] = useState(catalogVersion)
  useEffect(() => {
    const onUpdate = () => setVer(catalogVersion)
    catalogListeners.add(onUpdate)
    void ensureShapeCatalogLoaded()
    if (catalogVersion !== ver) setVer(catalogVersion)
    return () => {
      catalogListeners.delete(onUpdate)
    }
  }, [])
  return ver
}

export function getShapeZhName(id: number): string {
  return catalogZh.get(id) || `形状 #${id}`
}
