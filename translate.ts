import { RU_EN } from './ru-en'

const CYRILLIC = /[а-яёА-ЯЁ]/
const LATIN = /[A-Za-z]/
const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya'
}
const LATIN_TO_CYRILLIC_CONFUSABLE: Record<string, string> = {
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  H: 'Н',
  K: 'К',
  M: 'М',
  O: 'О',
  P: 'Р',
  T: 'Т',
  X: 'Х',
  Y: 'У',
  a: 'а',
  c: 'с',
  e: 'е',
  k: 'к',
  m: 'м',
  o: 'о',
  p: 'р',
  t: 'т',
  x: 'х',
  y: 'у'
}

export type TranslationMethod = 'dictionary' | 'latin' | 'transliteration' | 'untranslated'

export interface TranslationResult {
  input: string
  output: string | null
  method: TranslationMethod
}

function transliterateSlug(raw: string): string | null {
  const transliterated = raw
    .split('')
    .map(char => CYRILLIC_TO_LATIN[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')

  return transliterated || null
}

function normalizeConfusableChars(raw: string): string {
  const hasAnyCyrillic = CYRILLIC.test(raw)

  return raw
    .split(/(\s+)/)
    .map(part => {
      if (!part.trim()) return part

      const isMixedWord = CYRILLIC.test(part) && LATIN.test(part)
      const isStandalonePreposition = hasAnyCyrillic && /^(c|C)$/.test(part)

      if (!isMixedWord && !isStandalonePreposition) return part

      return part
        .split('')
        .map(char => LATIN_TO_CYRILLIC_CONFUSABLE[char] ?? char)
        .join('')
    })
    .join('')
}

export function translateSlug(raw: string): TranslationResult {
  const normalized = normalizeConfusableChars(raw).toLowerCase().replace(/\s+/g, ' ').trim()

  // 1. pure latin — just kebab-case it, no lookup needed
  if (!CYRILLIC.test(normalized)) {
    const output = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return { input: raw, output, method: 'latin' }
  }

  if (RU_EN[normalized]) {
    return { input: raw, output: RU_EN[normalized], method: 'dictionary' }
  }

  // 2. full phrase lookup with punctuation-normalized variants
  //    "Забыли пароль?" → "забыли пароль" → "forgot-password"
  const compact = normalized.replace(/[^а-яёa-z0-9\s]/g, '').trim()
  if (RU_EN[compact]) {
    return { input: raw, output: RU_EN[compact], method: 'dictionary' }
  }

  //    "VIN/Номер кузова" → "vin номер кузова" → "vin-or-body-number"
  const spaced = normalized
    .replace(/[^а-яёa-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (RU_EN[spaced]) {
    return { input: raw, output: RU_EN[spaced], method: 'dictionary' }
  }

  // 3. word by word — every word must be in dictionary, otherwise null
  const words = spaced.split(/\s+/).filter(Boolean)
  const resolved = words.map(word => {
    if (/^\d+$/.test(word)) return word // numbers pass through as-is
    return RU_EN[word] ?? null
  })

  const allResolved = resolved.every(r => r !== null)

  if (allResolved) {
    const output = (resolved as string[])
      .join('-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
    return { input: raw, output, method: 'dictionary' }
  }

  // 4. last resort — transliterate when dictionary coverage is missing
  return { input: raw, output: transliterateSlug(normalized), method: 'transliteration' }
}
