/**
 * 意向剧目分组排序（纯函数，无 Taro 依赖，便于单测）
 *
 * 规则：
 * 1. 分组顺序严格沿用后台 /v1/play-categories/public 返回的 sortOrder；
 * 2. 组内保持 /v1/plays/public 的返回顺序（后端按 createdAt desc 查询，新增剧目自然置顶）；
 * 3. 后台分类中不存在、但剧目仍在使用的类型（含未分类）按首次出现顺序追加到末尾，避免剧目丢失。
 */
export interface PlayOption {
  id: string
  title: string
  genre?: string
}

export interface PlayOptionGroup {
  name: string
  plays: PlayOption[]
}

export interface PublicPlayCategory {
  name: string
  sortOrder?: number
}

export function groupPlayOptions(
  plays: PlayOption[],
  categories: PublicPlayCategory[]
): PlayOptionGroup[] {
  // 先按后台 sortOrder 升序；同序或缺失时保持接口返回顺序
  const orderedCategories = categories
    .map((category, index) => ({ category, index }))
    .sort((a, b) => {
      const aOrder = Number(a.category.sortOrder)
      const bOrder = Number(b.category.sortOrder)
      const aValue = Number.isFinite(aOrder) ? aOrder : Number.MAX_SAFE_INTEGER
      const bValue = Number.isFinite(bOrder) ? bOrder : Number.MAX_SAFE_INTEGER
      return aValue - bValue || a.index - b.index
    })

  const categoryOrder: string[] = []
  const seen = new Set<string>()
  orderedCategories.forEach(({ category }) => {
    const name = String(category.name || '').trim()
    if (!name || seen.has(name)) return
    seen.add(name)
    categoryOrder.push(name)
  })

  // Map 保留插入顺序，用于把后台分类之外的类型稳定追加到末尾
  const buckets = new Map<string, PlayOption[]>()
  plays.forEach((play) => {
    const groupName = String(play.genre || '').trim() || '未分类'
    const bucket = buckets.get(groupName)
    if (bucket) bucket.push(play)
    else buckets.set(groupName, [play])
  })

  const groups: PlayOptionGroup[] = []
  categoryOrder.forEach((name) => {
    const list = buckets.get(name)
    if (list && list.length > 0) groups.push({ name, plays: list })
  })
  buckets.forEach((list, name) => {
    if (!seen.has(name)) groups.push({ name, plays: list })
  })
  return groups
}
