import { apiFetch } from '../api'
import { shrinkImage, shrinkAll, describeRejected } from '../lib/shrinkImage'
import React, { useState, useEffect, useCallback, useRef } from 'react'

const STATUS_LABELS = {
  draft:      { label: 'Чернова',     color: 'bg-gray-100 text-gray-600' },
  active:     { label: 'Активен',     color: 'bg-green-100 text-green-700' },
  terminated: { label: 'Прекратен',  color: 'bg-red-100 text-red-700' },
  archived:   { label: 'Архивиран',  color: 'bg-blue-100 text-blue-700' },
}

// Вид договор: наемен (класически) или интернет — Sky като доставчик на интернет.
// Държат се в отделни списъци и интернетът не пипа наема на имота.
const KIND_LABELS = {
  'наем':     { label: '🏠 Наемни',   one: 'Договор за наем' },
  'интернет': { label: '🌐 Интернет', one: 'Договор за интернет' },
}
const kindOf = c => (c?.kind || 'наем') === 'интернет' ? 'интернет' : 'наем'

const money2 = n => Number(n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Разсрочване на депозита по Чл.13 — трите вноски. Ползва се и в новата форма,
// и в редакцията, затова е отделен компонент върху {form, setForm}.
//
// Празни и трите полета = няма разсрочване (целият депозит при подписване).
// Затова включването ги попълва с нещо смислено, а изключването ги ИЗПРАЗВА —
// нула в „при подписване" би значела друго и бекендът я пази.
//
// Подразбирането при включване е ПОЛОВИНА С ПЪРВИЯ НАЕМ, ПОЛОВИНА С ВТОРИЯ,
// нищо при подписване — това е случаят, заради който изобщо има разсрочване.
// Първо беше „всичко при подписване" и трябваше да се нулират три полета на
// ръка, при което едно от тях лесно отиваше под нулата.
// Вноските идват от базата като JSON низ. Заварен договор няма такава колона —
// тогава двете стари полета са месечните вноски.
function parseDepositMonths(c) {
  if (c.deposit_months) {
    try {
      const a = JSON.parse(c.deposit_months)
      if (Array.isArray(a)) return a.map(v => String(v))
    } catch (_) { /* пада на старите полета */ }
  }
  const p1 = c.deposit_part_1, p2 = c.deposit_part_2
  if (p1 == null && p2 == null) return []
  return [String(p1 ?? 0), String(p2 ?? 0)]
}

const DEPOSIT_MAX_MONTHS = 12
const BG_MONTHS = ['януари','февруари','март','април','май','юни','юли','август','септември','октомври','ноември','декември']

// Името на наемния месец с отместване i от началната дата. Празна дата →
// „1-вата вноска", за да не лъжем с измислен месец.
function monthLabel(startDate, i) {
  const m = String(startDate || '').match(/^(\d{4})-(\d{2})/)
  // Без начална дата не измисляме месец. Окончанието е по рода на „вноска":
  // 1-ва, 2-ра, нататък -та.
  if (!m) return `${i + 1}-${i === 0 ? 'ва' : i === 1 ? 'ра' : 'та'} вноска`
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + i, 1))
  return BG_MONTHS[d.getUTCMonth()] + (d.getUTCFullYear() !== Number(m[1]) ? ' ' + d.getUTCFullYear() : '')
}

// Дели на n равни вноски; остатъкът отива на първите, за да е сборът точен.
function splitEvenly(total, n) {
  const c = Math.round((Number(total) || 0) * 100)
  const base = Math.floor(c / n), extra = c - base * n
  return Array.from({ length: n }, (_, i) => ((base + (i < extra ? 1 : 0)) / 100).toFixed(2))
}

function DepositSplit({ form, setForm }) {
  const deposit = Number(form.deposit) || 0
  const months = Array.isArray(form.deposit_months) ? form.deposit_months : []
  const atSigning = form.deposit_at_signing
  const on = months.length > 0 || String(atSigning ?? '') !== ''

  const sum = (Number(atSigning) || 0) + months.reduce((a, v) => a + (Number(v) || 0), 0)
  // Сравнение в стотинки — 166.67 × 3 иначе не дава 500.
  const matches = Math.round(sum * 100) === Math.round(deposit * 100)

  const setMonths = (n) => setForm(f => {
    const count = Math.max(1, Math.min(DEPOSIT_MAX_MONTHS, Number(n) || 1))
    const rest = (Number(f.deposit_at_signing) || 0)
    return { ...f, deposit_months: splitEvenly(deposit - rest, count) }
  })

  // Включването дава най-честия случай: нищо при подписване, по равно на
  // два наема. Първо беше „всичко при подписване" и трябваше да се нулира
  // на ръка, при което полето лесно отиваше под нулата.
  const toggle = (next) => setForm(f => next
    ? { ...f, deposit_at_signing: '0', deposit_months: splitEvenly(deposit, 2), deposit_part_1: '', deposit_part_2: '' }
    : { ...f, deposit_at_signing: '', deposit_months: [], deposit_part_1: '', deposit_part_2: '' })

  if (deposit < 0) {
    return (
      <div className="mt-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">
        Депозитът е <b>{money2(deposit)} €</b> — отрицателен. Поправи сумата
        по-горе; разсрочване върху отрицателен депозит няма смисъл.
      </div>
    )
  }
  if (!deposit) return null
  return (
    <div className={`mt-3 rounded-lg border p-3 ${on ? 'bg-amber-50 border-amber-200' : 'border-gray-200'}`}>
      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" checked={on} onChange={e => toggle(e.target.checked)}
          className="rounded border-gray-300 text-amber-600 focus:ring-amber-500" />
        <span className="text-sm font-semibold text-amber-900">Разсрочи депозита</span>
      </label>
      {!on && (
        <div className="text-xs text-gray-500 mt-1">
          Сега целият депозит {money2(deposit)} € се дължи при подписване.
        </div>
      )}
      {on && (
        <>
          <div className="flex items-end gap-2 mt-2">
            <div className="w-32">
              <label className="block text-[11px] font-medium text-amber-900 mb-1">При подписване</label>
              <input type="number" step="0.01" min="0" value={atSigning ?? ''}
                onChange={e => setForm(f => ({ ...f, deposit_at_signing: e.target.value }))}
                className="w-full border border-amber-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
            </div>
            <div className="w-40">
              <label className="block text-[11px] font-medium text-amber-900 mb-1">Брой месечни вноски</label>
              <input type="number" min="1" max={DEPOSIT_MAX_MONTHS} value={months.length}
                onChange={e => setMonths(e.target.value)}
                className="w-full border border-amber-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
            </div>
            <button type="button" onClick={() => setMonths(months.length)}
              className="px-2 py-1.5 text-xs border border-amber-300 text-amber-900 rounded-lg hover:bg-amber-100">
              Раздели по равно
            </button>
          </div>

          <div className="grid grid-cols-3 md:grid-cols-4 gap-2 mt-2">
            {months.map((v, i) => (
              <div key={i}>
                <label className="block text-[11px] font-medium text-amber-900 mb-1">
                  с наема за {monthLabel(form.start_date, i)}
                </label>
                <input type="number" step="0.01" min="0" value={v ?? ''}
                  onChange={e => setForm(f => {
                    const next = [...(f.deposit_months || [])]
                    next[i] = e.target.value
                    return { ...f, deposit_months: next }
                  })}
                  className="w-full border border-amber-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
            ))}
          </div>

          <div className={`text-xs mt-2 ${matches ? 'text-emerald-700' : 'text-red-600 font-semibold'}`}>
            {matches
              ? `✓ ${money2(sum)} € — сборът отговаря на депозита`
              : `Сборът е ${money2(sum)} €, а депозитът е ${money2(deposit)} €`}
          </div>
          <div className="text-[11px] text-amber-800 mt-1">
            Месеците се смятат от началната дата. Всяка вноска излиза като
            отделна депозитна фактура в своя месец и се описва в договора.
          </div>
        </>
      )}
    </div>
  )
}

function fmtDate(d) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('bg-BG')
}

const VIDEO_SURVEILLANCE_CLAUSE = `## Видеонаблюдение / Video Surveillance

Наемателят е уведомен и се съгласява, че входът на имота е обект на видеонаблюдение с камера (Reolink), монтирана с цел сигурност и контрол на достъпа. Записите се съхраняват до 60 дни и се изтриват автоматично след този срок, освен при необходимост за разследване на инцидент. Наемателят има право на достъп до записите, отнасящи се до него, и право да поиска тяхното изтриване съгласно Регламент (ЕС) 2016/679 (GDPR). Наемодателят не споделя записите с трети страни извън случаите, предвидени по закон. ||| The Tenant is informed and agrees that the entrance of the property is subject to video surveillance by camera (Reolink), installed for security and access control purposes. Recordings are stored for up to 60 days and automatically deleted thereafter, except when needed for incident investigation. The Tenant has the right to access recordings concerning them and to request their deletion in accordance with Regulation (EU) 2016/679 (GDPR). The Landlord does not share recordings with third parties except as required by law.`

const DEFAULT_TEMPLATE = `# ДОГОВОР ЗА НАЕМ НА НЕДВИЖИМ ИМОТ / RESIDENTIAL LEASE AGREEMENT
## № {{ДОГОВОР_НОМЕР}}

Днес, {{ДАТА_ДНЕС}}, в гр. София, между страните:
Today, {{ДАТА_ДНЕС}}, in Sofia, between the parties:

**НАЕМОДАТЕЛ / LANDLORD:** {{НАЕМОДАТЕЛ_ДАННИ_BG}}
{{НАЕМОДАТЕЛ_ДАННИ_EN}}

тел: {{НАЕМОДАТЕЛ_ТЕЛЕФОН}} / Tel: {{НАЕМОДАТЕЛ_ТЕЛЕФОН}}, IBAN: {{НАЕМОДАТЕЛ_IBAN}}

и / and

**НАЕМАТЕЛ / TENANT:** {{НАЕМАТЕЛ_ИМЕ}}, с адрес / address: {{НАЕМАТЕЛ_АДРЕС}}, ЕГН / ID No: {{НАЕМАТЕЛ_ЕГН}}, {{НАЕМАТЕЛ_ДОКУМЕНТ_ВИД}} № {{НАЕМАТЕЛ_ДОКУМЕНТ_НОМЕР}}, издаден в / issued in {{НАЕМАТЕЛ_ДОКУМЕНТ_СТРАНА}}, роден / born: {{НАЕМАТЕЛ_РОДЕН}}, тел: {{НАЕМАТЕЛ_ТЕЛЕФОН}}, имейл / email: {{НАЕМАТЕЛ_ИМЕЙЛ}}

се сключи настоящият договор / the following agreement is concluded:

## РАЗДЕЛ I. ПРЕДМЕТ НА ДОГОВОРА / SUBJECT MATTER

Чл. 1. Наемодателят предоставя на Наемателя за временно и възмездно ползване следния недвижим имот: {{ИМОТ_ОПИСАНИЕ}}, намиращ се на адрес: {{ИМОТ_АДРЕС}}, с площ {{ИМОТ_ПЛОЩ}} кв.м.

Art. 1. The Landlord provides the Tenant with temporary and paid use of the following real estate property: {{ИМОТ_ОПИСАНИЕ}}, located at: {{ИМОТ_АДРЕС}}, with an area of {{ИМОТ_ПЛОЩ}} sq.m.

Чл. 2. Имотът се предава на Наемателя на {{ДАТА_ПРЕДАВАНЕ}}.
Art. 2. The property is handed over to the Tenant on {{ДАТА_ПРЕДАВАНЕ}}.

## РАЗДЕЛ II. НАЕМНА ЦЕНА И НАЧИН НА ПЛАЩАНЕ / RENT AND PAYMENT

Чл. 3. Месечната наемна цена е {{НАЕМ}} {{ВАЛУТА}} ({{НАЕМ_ДУМИ}} {{ВАЛУТА_EN}}).
Art. 3. The monthly rent is {{НАЕМ}} {{ВАЛУТА}} ({{НАЕМ_ДУМИ}} {{ВАЛУТА_EN}}).

Чл. 4. Наемната цена се заплаща до {{ПАДЕЖ_ДЕН}}-то число на текущия месец по банков път на IBAN: {{НАЕМОДАТЕЛ_IBAN}}.
Art. 4. The rent is payable by the {{ПАДЕЖ_ДЕН}}th of each month by bank transfer to IBAN: {{НАЕМОДАТЕЛ_IBAN}}.

Чл. 5. При подписване на договора Наемателят заплаща депозит в размер на {{ДЕПОЗИТ}} {{ВАЛУТА}} ({{ДЕПОЗИТ_ДУМИ}} {{ВАЛУТА_EN}}), който се връща в 7-дневен срок след освобождаване на имота при липса на задължения и щети.
Art. 5. Upon signing, the Tenant pays a deposit of {{ДЕПОЗИТ}} {{ВАЛУТА}} ({{ДЕПОЗИТ_ДУМИ}} {{ВАЛУТА_EN}}), refundable within 7 days after vacating the property, subject to no outstanding obligations or damages.

## РАЗДЕЛ III. СРОК / DURATION

Чл. 6. Договорът се сключва за срок от {{ДАТА_НАЧАЛО}} до {{ДАТА_КРАЙ}}.
Art. 6. This Agreement is concluded for the period from {{ДАТА_НАЧАЛО}} to {{ДАТА_КРАЙ}}.

Чл. 7. При желание за прекратяване всяка от страните уведомява другата в 30-дневен срок предварително.
Art. 7. Either party wishing to terminate shall give 30 days' advance written notice.

## РАЗДЕЛ IV. ПРАВА И ЗАДЪЛЖЕНИЯ / RIGHTS AND OBLIGATIONS

Чл. 8. Наемателят се задължава да:
1. Заплаща наема в уговорения срок;
2. Ползва имота по предназначение;
3. Не извършва промени без писменото съгласие на Наемодателя;
4. Поддържа имота в добро техническо и санитарно-хигиенно състояние.

Art. 8. The Tenant undertakes to:
1. Pay the rent on the agreed dates;
2. Use the property for its intended purpose;
3. Not make alterations without the written consent of the Landlord;
4. Maintain the property in good technical and sanitary condition.

Чл. 9. Наемодателят се задължава да осигури спокойното ползване на имота за уговорения срок.
Art. 9. The Landlord undertakes to ensure the Tenant's quiet enjoyment of the property for the agreed term.

## РАЗДЕЛ V. ДОПЪЛНИТЕЛНИ УСЛОВИЯ / ADDITIONAL CONDITIONS

{{УСЛОВИЯ}}

---

Договорът се подписа в два еднакви екземпляра — по един за всяка от страните.
This Agreement is signed in two identical copies — one for each party.

**НАЕМОДАТЕЛ / LANDLORD:** {{НАЕМОДАТЕЛ_ПОДПИС_BG}}
{{НАЕМОДАТЕЛ_ПОДПИС_EN}}

**НАЕМАТЕЛ / TENANT:** {{НАЕМАТЕЛ_ИМЕ}}

_________________________                    _________________________`

const GARAGE_TEMPLATE = `# ДОГОВОР ЗА НАЕМ НА НЕДВИЖИМ ИМОТ / LEASE AGREEMENT FOR REAL ESTATE
## № {{ДОГОВОР_НОМЕР}}

Днес, {{ДАТА_ДНЕС}}, в гр. София, на основание чл. 228-239 от ЗЗД се сключи настоящият договор за наем на недвижим имот между страните:
Today, {{ДАТА_ДНЕС}}, in Sofia, pursuant to Art. 228-239 of the Obligations and Contracts Act, the following lease agreement is concluded between:

**НАЕМОДАТЕЛ / LANDLORD:** {{НАЕМОДАТЕЛ_ДАННИ_BG}}
{{НАЕМОДАТЕЛ_ДАННИ_EN}}

тел / Tel: {{НАЕМОДАТЕЛ_ТЕЛЕФОН}}, IBAN: {{НАЕМОДАТЕЛ_IBAN}}, ел.поща / e-mail: {{НАЕМОДАТЕЛ_ИМЕЙЛ}}

и / and

**НАЕМАТЕЛ / TENANT:** {{НАЕМАТЕЛ_ИМЕ}}, ЕИК/ЕГН / ID: {{НАЕМАТЕЛ_ЕГН}}, с адрес / address: {{НАЕМАТЕЛ_АДРЕС}}, представлявано от / represented by: {{НАЕМАТЕЛ_МОЛ}}, тел / Tel: {{НАЕМАТЕЛ_ТЕЛЕФОН}}, ел.поща / e-mail: {{НАЕМАТЕЛ_ИМЕЙЛ}}

## I. ПРЕДМЕТ НА ДОГОВОРА / SUBJECT MATTER

Чл.1. Наемодателят предоставя на Наемателя за временно и възмездно ползване следния недвижим имот: {{ИМОТ_ОПИСАНИЕ}}, находящ се на адрес: {{ИМОТ_АДРЕС}}.
Art. 1. The Landlord provides the Tenant with temporary paid use of the following real estate: {{ИМОТ_ОПИСАНИЕ}}, located at: {{ИМОТ_АДРЕС}}.

Чл.2. Наемодателят декларира, че притежава в пълен обем правото на собственост върху имота и че същият не е обременен с вещни или облигационни тежести, които биха възпрепятствали спокойното му използване от Наемателя.
Art. 2. The Landlord declares full ownership of the property and that it is free from any encumbrances that would prevent the Tenant's quiet enjoyment.

Чл.3. Имотът ще бъде използван за съхранение на лека кола или друго моторно превозно средство. Промяна на предназначението може да се извършва само с предварително писмено съгласие на Наемодателя.
Art. 3. The property shall be used for parking/storage of a passenger car or other motor vehicle. Change of use requires prior written consent of the Landlord.

Чл.4. Не се допуска преотдаване на имота под наем или преотстъпването му на трети лица без изрично писмено съгласие на Наемодателя.
Art. 4. Sub-letting or transfer of the property to third parties is not permitted without the Landlord's explicit written consent.

## II. ЦЕНА И НАЧИН НА ПЛАЩАНЕ / RENT AND PAYMENT

Чл.5. Наемателят заплаща месечен наем в размер на {{НАЕМ}} {{ВАЛУТА}} ({{НАЕМ_ДУМИ}} {{ВАЛУТА_EN}}) с включено ДДС.
Art. 5. The Tenant shall pay a monthly rent of {{НАЕМ}} {{ВАЛУТА}} ({{НАЕМ_ДУМИ}} {{ВАЛУТА_EN}}) inclusive of VAT.

Чл.6. Месечната наемна цена е твърда и подлежи на ежегодно индексиране от минимум 3%, но не по-малко от официално обявената за страната инфлация от НСИ.
Art. 6. The monthly rent is fixed and subject to annual indexation of minimum 3%, but not less than the officially announced inflation rate by the National Statistics Institute.

Чл.7. Наемателят заплаща наема предварително от 1-во до {{ПАДЕЖ_ДЕН}}-то число на всеки месец по банков път на IBAN: {{НАЕМОДАТЕЛ_IBAN}}.
Art. 7. The Tenant pays the rent in advance from the 1st to the {{ПАДЕЖ_ДЕН}}th of each month by bank transfer to IBAN: {{НАЕМОДАТЕЛ_IBAN}}.

Чл.8. При подписване на договора Наемателят заплаща гаранционен депозит в размер на {{ДЕПОЗИТ}} {{ВАЛУТА}} ({{ДЕПОЗИТ_ДУМИ}} {{ВАЛУТА_EN}}). Депозитът се връща в срок до 30 дни след прекратяване на договора при спазване на всички задължения.
Art. 8. Upon signing, the Tenant pays a security deposit of {{ДЕПОЗИТ}} {{ВАЛУТА}} ({{ДЕПОЗИТ_ДУМИ}} {{ВАЛУТА_EN}}). The deposit shall be refunded within 30 days after termination, subject to all obligations being fulfilled.

## III. ПРЕДАВАНЕ НА ИМОТА / HANDOVER

Чл.9. Имотът се предава на Наемателя на {{ДАТА_ПРЕДАВАНЕ}}, за което страните подписват Приемо-предавателен протокол.
Art. 9. The property is handed over to the Tenant on {{ДАТА_ПРЕДАВАНЕ}}, evidenced by a signed Handover Protocol.

Чл.10. В 7-дневен срок след прекратяването на договора Наемателят е длъжен да предаде обратно имота на Наемодателя в същото състояние, в което е бил приет. При неспазване Наемателят дължи неустойка от 0,5% на ден от размера на месечния наем.
Art. 10. Within 7 days of termination the Tenant must return the property in the same condition as received. Non-compliance entails a penalty of 0.5% per day of the monthly rent.

## IV. ПРАВА И ЗАДЪЛЖЕНИЯ НА НАЕМОДАТЕЛЯ / LANDLORD'S RIGHTS AND OBLIGATIONS

Чл.11. Наемодателят се задължава да предаде имота в състояние, годно за ползване, и да осигури безпрепятственото му ползване за срока на договора.
Art. 11. The Landlord undertakes to deliver the property in a condition suitable for use and to ensure the Tenant's unobstructed enjoyment throughout the lease term.

## V. ПРАВА И ЗАДЪЛЖЕНИЯ НА НАЕМАТЕЛЯ / TENANT'S RIGHTS AND OBLIGATIONS

Чл.12. Наемателят се задължава да:
1. Заплаща в срок уговорения месечен наем;
2. Ползва имота по предназначение и да полага грижата на добрия стопанин;
3. Заплаща разходите по отстраняването на дребни повреди при обикновено ползване;
4. Уведомява незабавно Наемодателя за възникнали аварии;
5. Осигурява достъп на Наемодателя с цел констатиране спазването на условията по договора;
6. Заплаща всички такси и режийни разноски по имота, включително за електроенергия.

Art. 12. The Tenant undertakes to:
1. Pay the agreed monthly rent on time;
2. Use the property for its intended purpose with due care;
3. Cover costs for minor repairs arising from ordinary use;
4. Immediately notify the Landlord of any emergencies or defects;
5. Provide the Landlord access for inspection purposes;
6. Pay all utility charges, including electricity.

## VI. ПОДДЪРЖАНЕ И РЕМОНТИ / MAINTENANCE AND REPAIRS

Чл.13. Всички разходи, свързани с ползването на имота, включително за електроенергия, са изцяло за сметка на Наемателя.
Art. 13. All costs related to the use of the property, including electricity, are entirely at the Tenant's expense.

Чл.14. Ремонти и подобрения могат да се извършват само след писмено съгласие на Наемодателя. Наемодателят не дължи обезщетение за направени подобрения след прекратяване на договора.
Art. 14. Repairs and improvements may only be carried out with the Landlord's written consent. The Landlord owes no compensation for improvements upon termination.

Абонатни номера / Subscriber numbers:
ЕЛЕКТРИЧЕСТВО / ELECTRICITY: {{АБОНАТ_ТОК}}

## VII. СРОК И ПРЕКРАТЯВАНЕ / DURATION AND TERMINATION

Чл.15. Договорът се сключва за срок от {{ДАТА_НАЧАЛО}} до {{ДАТА_КРАЙ}}.
Art. 15. This Agreement is concluded from {{ДАТА_НАЧАЛО}} to {{ДАТА_КРАЙ}}.

Чл.16. Договорът се прекратява: а) с изтичане на срока — при липса на едномесечно предизвестие преди края на срока, договорът се счита продължен за нов 12-месечен срок; б) с едномесечно предизвестие от всяка страна след 11-ия месец; в) незабавно от Наемодателя при неплащане на наема или консумативи за повече от 20 дни.
Art. 16. This Agreement terminates: a) upon expiry — if no one-month notice is given before expiry, it is automatically renewed for a new 12-month term; b) upon one-month written notice by either party after the 11th month; c) immediately by the Landlord in case of non-payment of rent or utilities for more than 20 days.

Чл.17. При предсрочно прекратяване без спазване на предизвестието, неизправната страна дължи обезщетение в размер на един месечен наем. При предсрочно прекратяване от Наемателя депозитът не се възстановява.
Art. 17. Early termination without notice entitles the other party to compensation equal to one month's rent. In case of early termination by the Tenant, the deposit is non-refundable.

## VIII. НЕУСТОЙКИ / PENALTIES

Чл.18. При забава в плащането на наем Наемателят дължи неустойка от 0,5% на ден от незаплатената сума, но не повече от размера на годишния наем.
Art. 18. For late payment of rent, the Tenant owes a penalty of 0.5% per day on the unpaid amount, not exceeding the annual rent.

## IX. ОБЩИ РАЗПОРЕДБИ / GENERAL PROVISIONS

Чл.19. Всички изменения и допълнения към договора са валидни само в писмена форма и подписани от двете страни.
Art. 19. All amendments to this Agreement are valid only in written form and signed by both parties.

Чл.20. За всички спорове страните уреждат отношенията си чрез споразумение. При непостигане на съгласие спорът се решава от компетентния съд.
Art. 20. All disputes shall first be resolved by mutual agreement. Failing that, the competent court shall have jurisdiction.

{{УСЛОВИЯ}}

---

Договорът се подписа в два еднообразни екземпляра — по един за всяка от страните.
This Agreement is signed in two identical copies — one for each party.

**НАЕМОДАТЕЛ / LANDLORD:** {{НАЕМОДАТЕЛ_ПОДПИС_BG}}
{{НАЕМОДАТЕЛ_ПОДПИС_EN}}

**НАЕМАТЕЛ / TENANT:** {{НАЕМАТЕЛ_ИМЕ}}

_________________________                    _________________________`

const INTERNET_TEMPLATE = `# ДОГОВОР ЗА ДОСТЪП ДО ИНТЕРНЕТ
## № {{ДОГОВОР_НОМЕР}}

Днес, {{ДАТА_ДНЕС}}, в гр. София, между:

**ДОСТАВЧИК:** {{НАЕМОДАТЕЛ_ИМЕ}}, ЕИК {{НАЕМОДАТЕЛ_ЕГН}}, седалище и адрес на управление: {{НАЕМОДАТЕЛ_АДРЕС}}, представлявано от {{НАЕМОДАТЕЛ_МОЛ}}, наричано по-долу ДОСТАВЧИК,

и

**АБОНАТ:** {{НАЕМАТЕЛ_ИМЕ}}, ЕГН/ЛНЧ {{НАЕМАТЕЛ_ЕГН}}, документ за самоличност {{НАЕМАТЕЛ_ДОКУМЕНТ}}, адрес: {{НАЕМАТЕЛ_АДРЕС}}, тел. {{НАЕМАТЕЛ_ТЕЛЕФОН}}, e-mail {{НАЕМАТЕЛ_ИМЕЙЛ}}, наричан/а по-долу АБОНАТ,

се сключи настоящият договор за следното:

## I. ПРЕДМЕТ

Чл. 1. (1) ДОСТАВЧИКЪТ предоставя на АБОНАТА услуга „достъп до интернет" чрез безжична (Wi-Fi) и/или кабелна мрежа в обекта на адрес: **{{ИМОТ_АДРЕС}}**.
(2) Услугата се предоставя по абонаментен план: **{{УСЛОВИЯ}}**. Параметрите на плана са описани в Приложение № 1.
(3) Услугата е предназначена за лично ползване от АБОНАТА и лицата от неговото домакинство в обекта.

## II. ЦЕНА И ПЛАЩАНЕ

Чл. 2. (1) Месечната абонаментна такса е **{{НАЕМ}} {{ВАЛУТА}}** ({{НАЕМ_ДУМИ}}) с включен ДДС.
(2) Услугата е **предплатена**: АБОНАТЪТ заплаща таксата авансово за всеки период от 30 дни през онлайн портала на ДОСТАВЧИКА (с банкова карта) или по банков път на IBAN {{НАЕМОДАТЕЛ_IBAN}}.
(3) За всяко плащане ДОСТАВЧИКЪТ издава фактура, достъпна в онлайн портала.

## III. АКТИВИРАНЕ И СПИРАНЕ

Чл. 3. (1) Достъпът се активира автоматично след получаване на плащането и е валиден за платения период.
(2) При изтичане на платения период без ново плащане достъпът се **спира автоматично**, без това да се счита за прекратяване на договора. Достъпът се възстановява автоматично при следващо плащане.
(3) ДОСТАВЧИКЪТ не дължи обезщетение за времето, в което услугата е спряна поради неплащане.

## IV. ПРАВА И ЗАДЪЛЖЕНИЯ НА ДОСТАВЧИКА

Чл. 4. ДОСТАВЧИКЪТ се задължава да поддържа услугата в изправност и да уведомява предварително за планирани профилактични прекъсвания, доколкото зависят от него.

Чл. 5. ДОСТАВЧИКЪТ има право да управлява трафика с оглед сигурността и целостта на мрежата и да инсталира в обекта техническо оборудване (рутер), което остава негова собственост.

## V. ПРАВА И ЗАДЪЛЖЕНИЯ НА АБОНАТА

Чл. 6. АБОНАТЪТ се задължава:
1. да ползва услугата законосъобразно и да не я предоставя на трети лица извън обекта;
2. да пази оборудването на ДОСТАВЧИКА и да не променя настройките му; при повреда по негова вина заплаща ремонта или подмяната;
3. да не разпространява паролата за достъп до мрежата извън домакинството си.

Чл. 7. АБОНАТЪТ има право да ползва услугата по избрания план за целия платен период и да сменя плана през онлайн портала.

## VI. СРОК И ПРЕКРАТЯВАНЕ

Чл. 8. (1) Договорът влиза в сила от {{ДАТА_НАЧАЛО}} и се сключва **за срока на договора за наем** на АБОНАТА за същия обект.
(2) Договорът се прекратява автоматично с прекратяването на договора за наем, както и по взаимно съгласие или с едномесечно писмено предизвестие от всяка от страните.
(3) Предплатени, но неизползвани периоди не се възстановяват при прекратяване по инициатива на АБОНАТА.

## VII. ОТГОВОРНОСТ

Чл. 9. ДОСТАВЧИКЪТ не отговаря за прекъсвания, причинени от подземния доставчик на свързаност, електрозахранването, действия на трети лица или непреодолима сила, както и за съдържанието, до което АБОНАТЪТ получава достъп.

## VIII. ЛИЧНИ ДАННИ

Чл. 10. Личните данни на АБОНАТА се обработват само за изпълнението на този договор и за издаване на фактури, при спазване на Регламент (ЕС) 2016/679 (GDPR).

## IX. ЗАКЛЮЧИТЕЛНИ РАЗПОРЕДБИ

Чл. 11. Изменения се правят само писмено. За неуредените въпроси се прилага българското законодателство. Договорът се подписва в два еднообразни екземпляра.

---

За ДОСТАВЧИКА: ____________________          За АБОНАТА: ____________________
({{НАЕМОДАТЕЛ_ИМЕ}})                            ({{НАЕМАТЕЛ_ИМЕ}})

## ПРИЛОЖЕНИЕ № 1 — ПАРАМЕТРИ НА УСЛУГАТА

Абонаментен план: {{УСЛОВИЯ}}
Месечна такса: {{НАЕМ}} {{ВАЛУТА}} с ДДС, предплатено за 30 дни
Технология: оптична връзка до сградата, Wi-Fi / LAN в обекта
Скорост (download/upload): съгласно плана — до посочените Mbps, реално постижимата зависи от устройството и натоварването
Трафик: неограничен · Устройства: неограничени в рамките на домакинството
Спиране при неплащане: автоматично, след изтичане на платения период · Възстановяване: автоматично при плащане
Поддръжка: през онлайн портала (Поддръжка) или на info@skycapital.pro`

const PLACEHOLDER_HELP = [
  ['{{ДОГОВОР_НОМЕР}}', 'Номер на договора'],
  ['{{ДАТА_ДНЕС}}', 'Днешна дата'],
  ['{{ДАТА_НАЧАЛО}}', 'Начална дата'],
  ['{{ДАТА_КРАЙ}}', 'Крайна дата'],
  ['{{ДАТА_ПРЕДАВАНЕ}}', 'Дата на предаване'],
  ['{{НАЕМОДАТЕЛ_ДАННИ_BG}}', 'Наемодател BG (авто)'],
  ['{{НАЕМОДАТЕЛ_ДАННИ_EN}}', 'Наемодател EN (авто)'],
  ['{{НАЕМОДАТЕЛ_ПОДПИС_BG}}', 'Подпис BG (авто)'],
  ['{{НАЕМОДАТЕЛ_ПОДПИС_EN}}', 'Подпис EN (авто)'],
  ['{{НАЕМОДАТЕЛ_ИМЕ}}', 'Иле/фирма наемодател'],
  ['{{НАЕМОДАТЕЛ_АДРЕС}}', 'Адрес наемодател'],
  ['{{НАЕМОДАТЕЛ_ЕГН}}', 'ЕГН/ЕИК наемодател'],
  ['{{НАЕМОДАТЕЛ_IBAN}}', 'IBAN'],
  ['{{НАЕМОДАТЕЛ_ТЕЛЕФОН}}', 'Тел. наемодател'],
  ['{{НАЕМАТЕЛ_ИМЕ}}', 'Наемател'],
  ['{{НАЕМАТЕЛ_ЕГН}}', 'ЕГН наемател'],
  ['{{НАЕМАТЕЛ_ТЕЛЕФОН}}', 'Тел. наемател'],
  ['{{НАЕМАТЕЛ_ДОКУМЕНТ_ВИД}}', 'Вид документ (паспорт/ЛК)'],
  ['{{НАЕМАТЕЛ_ДОКУМЕНТ_НОМЕР}}', 'Номер на документа'],
  ['{{НАЕМАТЕЛ_ДОКУМЕНТ_ДАТА}}', 'Дата на издаване'],
  ['{{НАЕМАТЕЛ_ДОКУМЕНТ_ВАЛИДЕН}}', 'Валиден до'],
  ['{{НАЕМАТЕЛ_ДОКУМЕНТ_СТРАНА}}', 'Страна издател'],
  ['{{НАЕМАТЕЛ_РОДЕН}}', 'Дата на раждане'],
  ['{{ИМОТ_АДРЕС}}', 'Адрес на имота'],
  ['{{ИМОТ_ПЛОЩ}}', 'Площ кв.м'],
  ['{{НАЕМ}}', 'Наем (число)'],
  ['{{НАЕМ_ДУМИ}}', 'Наем с думи'],
  ['{{ДЕПОЗИТ}}', 'Депозит (число)'],
  ['{{ДЕПОЗИТ_ДУМИ}}', 'Депозит с думи'],
  ['{{ВАЛУТА}}', 'Валута (€/лв.)'],
  ['{{ВАЛУТА_EN}}', 'Валута EN (euros/leva)'],
  ['{{НАЕМАТЕЛ_МОЛ}}', 'МОЛ на наемател (фирма)'],
  ['{{АБОНАТ_ТОК}}', 'Абонатен № ток'],
  ['{{ПАДЕЖ_ДЕН}}', 'Ден за плащане'],
  ['{{УСЛОВИЯ}}', 'Допълн. условия'],
]

export default function Contracts({ API, role }) {
  // Счетоводителят вижда договорите САМО за четене — без създаване, промяна,
  // активиране, изпращане и триене (сървърът отказва записите и сам).
  const ro = role === 'accountant'
  const [tab, setTab] = useState('list') // list | templates | new
  const [cardMore, setCardMore] = useState(null) // телефон: картата с отворени „⋯“ действия
  const [contracts, setContracts] = useState([])
  const [templates, setTemplates] = useState([])
  const [properties, setProperties] = useState([])
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState(null)

  // Filters
  const [filterStatus, setFilterStatus] = useState('')
  const [kindTab, setKindTab] = useState('наем') // 🏠 наемни | 🌐 интернет
  const [search, setSearch] = useState('')

  // Template editor
  const [editingTemplate, setEditingTemplate] = useState(null)
  const [templateForm, setTemplateForm] = useState({ name: '', content: DEFAULT_TEMPLATE, kind: 'наем' })
  const [logoFile, setLogoFile] = useState(null)
  const logoInputRef = useRef()

  // New contract form
  const [newForm, setNewForm] = useState({
    template_id: '', property_id: '', kind: 'наем',
    landlord_type: 'физическо',
    landlord_name: '', landlord_address: '', landlord_egn: '', landlord_phone: '',
    landlord_lk: '', landlord_lk_date: '',
    tenant_name: '', tenant_address: '', tenant_egn: '', tenant_phone: '', tenant_email: '',
    tenant_mol: '',
    tenant_doc: 'лична карта', tenant_doc_number: '', tenant_doc_date: '', tenant_doc_valid_until: '',
    tenant_doc_country: 'България', tenant_dob: '',
    // Втори ползвател — страна по договора, солидарно отговорен. Празно
    // име значи „няма втори" и нищо в договора не се променя.
    tenant2_on: false,
    tenant2_name: '', tenant2_egn: '', tenant2_mol: '', tenant2_address: '',
    tenant2_phone: '', tenant2_email: '', tenant2_dob: '',
    tenant2_doc: 'лична карта', tenant2_doc_number: '', tenant2_doc_date: '',
    tenant2_doc_valid_until: '', tenant2_doc_country: 'България',
    id_front_path: '', id_back_path: '',
    property_address: '', property_description: '', property_area: '',
    monthly_rent: '', currency: 'EUR', deposit: '', payment_day: '5',
    // Разсрочване — празно значи „целият депозит при подписване".
    // deposit_months е МАСИВ със сумите по наемни месеци (до 12).
    deposit_at_signing: '', deposit_months: [], deposit_part_1: '', deposit_part_2: '',
    start_date: '', end_date: '', delivery_date: '', conditions: '', notes: '',
    video_surveillance_clause: false,
  })
  const [creating, setCreating] = useState(false)
  const [idFront, setIdFront] = useState(null)
  const [idBack, setIdBack] = useState(null)
  const [extractingId, setExtractingId] = useState(false)
  const [idWarnings, setIdWarnings] = useState([])   // бележки от проверката на разчетеното
  const [directory, setDirectory] = useState([])   // указател на наематели
  const [savingParty, setSavingParty] = useState(false)

  // Архив на съществуващи договори (качен скан → AI extract → apply)
  const [scanFiles, setScanFiles] = useState([])
  const [scanBusy, setScanBusy] = useState(false)
  const [scanResult, setScanResult] = useState(null)  // { scan_file, extracted, suggested_property }
  const [scanPropId, setScanPropId] = useState('')
  const [scanUpdateProp, setScanUpdateProp] = useState(true)

  const scanExtract = async () => {
    if (!scanFiles.length) { showToast('Избери PDF или снимки на договора', 'error'); return }
    setScanBusy(true); setScanResult(null)
    try {
      const fd = new FormData()
      for (const f of scanFiles) fd.append('files', f)
      const r = await apiFetch(`${API}/api/contract-scans/extract`, { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) { showToast(d.error || 'Грешка при разчитане', 'error'); setScanBusy(false); return }
      setScanResult(d)
      setScanPropId(d.suggested_property ? String(d.suggested_property.id) : '')
      setScanBusy(false)
    } catch (e) { showToast('Сървърна грешка', 'error'); setScanBusy(false) }
  }

  const scanApply = async () => {
    if (!scanResult) return
    setScanBusy(true)
    try {
      const r = await apiFetch(`${API}/api/contract-scans/apply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scan_file: scanResult.scan_file, ...scanResult.extracted,
          property_id: scanPropId || null, update_property: scanUpdateProp,
        }),
      })
      const d = await r.json()
      if (!r.ok) { showToast(d.error || 'Грешка', 'error'); setScanBusy(false); return }
      showToast('Договорът е архивиран' + (scanUpdateProp && scanPropId ? ' + имотът е актуализиран' : ''))
      setScanFiles([]); setScanResult(null); setScanBusy(false)
      load(); setTab('list')
    } catch (e) { showToast('Сървърна грешка', 'error'); setScanBusy(false) }
  }

  const setExtractedField = (k, v) => setScanResult(s => ({ ...s, extracted: { ...s.extracted, [k]: v } }))

  // Извличане на данни от снимки на лична карта (Claude Vision) → попълва полетата
  const extractId = async () => {
    if (!idFront) { showToast('Качи поне лицевата страна на личната карта', 'error'); return }
    setExtractingId(true)
    try {
      // Смаляване преди качване — снимка на лична карта от телефон редовно
      // надхвърля 10 MB и сървърът я отказваше още на входа. От компютър
      // файловете са малки, затова там работеше. 1600px стигат за четене на
      // документа; сървърът и без това смалява до същото преди да го прати.
      const [front, back] = await Promise.all([shrinkImage(idFront), idBack ? shrinkImage(idBack) : null])
      const { ok, message } = describeRejected([front, back].filter(Boolean))
      if (message) { showToast(message, 'error'); if (!ok.length) return }

      const fd = new FormData()
      fd.append('front', front)
      if (back) fd.append('back', back)
      const r = await apiFetch(`${API}/api/contracts/extract-id`, { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) { showToast(d.error || 'Грешка при извличане', 'error'); return }
      const x = d.data || {}
      setNewForm(f => ({
        ...f,
        tenant_name:        x.tenant_name      || f.tenant_name,
        tenant_egn:         x.egn              || f.tenant_egn,
        tenant_address:     x.permanent_address|| f.tenant_address,
        tenant_dob:         x.birth_date       || f.tenant_dob,
        tenant_doc:         'лична карта',
        tenant_doc_number:  x.id_number        || f.tenant_doc_number,
        tenant_doc_date:    x.id_issued_date   || f.tenant_doc_date,
        tenant_doc_valid_until: x.id_valid_until || f.tenant_doc_valid_until,
        tenant_doc_country: f.tenant_doc_country || 'България',
        id_front_path:      d.id_front_path    || '',
        id_back_path:       d.id_back_path     || '',
      }))
      setIdWarnings(Array.isArray(d.warnings) ? d.warnings : [])
      showToast((d.warnings || []).length
        ? 'Данните са извлечени, но има какво да се сверѝ — виж бележките под бутона'
        : 'Данните са извлечени — прегледай ги (особено ЕГН и номера) преди запазване',
        (d.warnings || []).length ? 'error' : 'success')
    } catch (e) {
      showToast('Грешка при извличане', 'error')
    } finally { setExtractingId(false) }
  }

  // Указател на наематели — преизползваеми контакти
  const loadDirectory = () => apiFetch(`${API}/api/contracts/parties`)
    .then(r => r.ok ? r.json() : []).then(d => setDirectory(Array.isArray(d) ? d : [])).catch(() => {})

  const applyParty = (id) => {
    const p = directory.find(x => x.id === Number(id))
    if (!p) return
    setNewForm(f => ({
      ...f,
      tenant_name: p.name || '', tenant_egn: p.egn || '', tenant_address: p.address || '',
      tenant_phone: p.phone || '', tenant_email: p.email || '', tenant_dob: p.dob || '',
      tenant_doc: p.doc_type || f.tenant_doc, tenant_doc_number: p.doc_number || '', tenant_doc_date: p.doc_date || '',
      tenant_doc_country: p.doc_country || f.tenant_doc_country,
    }))
  }

  // Същото автопопълване от указателя, но за втория ползвател.
  const applyParty2 = (id) => {
    const p = directory.find(x => x.id === Number(id))
    if (!p) return
    setNewForm(f => ({
      ...f,
      tenant2_name: p.name || '', tenant2_egn: p.egn || '', tenant2_address: p.address || '',
      tenant2_phone: p.phone || '', tenant2_email: p.email || '', tenant2_dob: p.dob || '',
      tenant2_doc: p.doc_type || f.tenant2_doc, tenant2_doc_number: p.doc_number || '',
      tenant2_doc_date: p.doc_date || '', tenant2_doc_country: p.doc_country || f.tenant2_doc_country,
    }))
  }

  const saveParty = async () => {
    if (!newForm.tenant_name) { showToast('Първо въведи име на наемател', 'error'); return }
    setSavingParty(true)
    try {
      const body = {
        name: newForm.tenant_name, egn: newForm.tenant_egn, address: newForm.tenant_address,
        phone: newForm.tenant_phone, email: newForm.tenant_email, doc_type: newForm.tenant_doc,
        doc_number: newForm.tenant_doc_number,
        doc_date: newForm.tenant_doc_date, doc_country: newForm.tenant_doc_country, dob: newForm.tenant_dob,
      }
      const r = await apiFetch(`${API}/api/contracts/parties`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const d = await r.json()
      if (!r.ok) { showToast(d.error || 'Грешка', 'error'); return }
      showToast('Наемателят е запазен в указателя ✓')
      loadDirectory()
    } catch (e) { showToast('Грешка', 'error') } finally { setSavingParty(false) }
  }

  // Actions
  const [sending, setSending] = useState(null)
  const [sendingKontrolisi, setSendingKontrolisi] = useState(null)
  const [termModal, setTermModal] = useState(null)
  // ✏️ Редакция на договор (забравена такса, грешна дата, контакт…) — PUT + нов PDF
  const [editModal, setEditModal] = useState(null)
  const [editForm, setEditForm] = useState({})
  const [editSaving, setEditSaving] = useState(false)
  const [internetPlans, setInternetPlans] = useState([])
  useEffect(() => {
    if (ro) return // плановете трябват само при създаване/редакция
    apiFetch(`${API}/api/internet/plans`).then(r => r.json()).then(d => setInternetPlans(Array.isArray(d) ? d : [])).catch(() => setInternetPlans([]))
  }, [API, ro])
  // Планът за имота: единственият активен план, ограничен до този имот (иначе null)
  const plansFor = (propId) => {
    const pid = Number(propId)
    const ids = v => String(v || '').split(',').map(x => Number(x.trim())).filter(Boolean)
    return internetPlans.filter(p => p.active && (!ids(p.property_ids).length || ids(p.property_ids).includes(pid)))
  }
  const isNetForm = newForm.kind === 'интернет'
  const planPriceFor = (propId) => {
    const pid = Number(propId)
    if (!pid) return null
    const ids = v => String(v || '').split(',').map(x => Number(x.trim())).filter(Boolean)
    const mine = internetPlans.filter(p => p.active && ids(p.property_ids).includes(pid))
    return mine.length === 1 ? Number(mine[0].price) : null
  }
  const openEdit = (c) => {
    setEditForm({
      tenant_name: c.tenant_name || '', tenant_email: c.tenant_email || '', tenant_phone: c.tenant_phone || '',
      monthly_rent: c.monthly_rent ?? '', currency: c.currency || 'EUR', deposit: c.deposit ?? '',
      deposit_at_signing: c.deposit_at_signing ?? '',
      // В базата е JSON; заварен договор без колоната пада на двете стари.
      deposit_months: parseDepositMonths(c),
      deposit_part_1: c.deposit_part_1 ?? '', deposit_part_2: c.deposit_part_2 ?? '',
      payment_day: c.payment_day ?? 5, start_date: c.start_date || '', end_date: c.end_date || '', notes: c.notes || '',
      conditions: c.conditions || '', template_id: c.template_id || '',
      landlord_type: c.landlord_type || 'физическо', landlord_name: c.landlord_name || '',
      landlord_egn: c.landlord_egn || '', landlord_address: c.landlord_address || '',
      landlord_lk: c.landlord_lk || '', landlord_lk_date: c.landlord_lk_date || '',
    })
    setEditModal(c)
  }
  const saveEdit = () => {
    const c = editModal
    if (kindOf(c) === 'интернет' && !(Number(editForm.monthly_rent) > 0)) { showToast('Въведи месечна такса за интернет', 'error'); return }
    setEditSaving(true)
    apiFetch(`${API}/api/contracts/${c.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(editForm) })
      .then(r => r.json())
      .then(d => {
        if (!d.ok) return showToast('Грешка: ' + d.error, 'error')
        showToast(d.regenerated ? 'Запазено — PDF-ът е генериран наново' : 'Запазено')
        setEditModal(null); load()
      })
      .catch(e => showToast('Грешка: ' + e.message, 'error'))
      .finally(() => setEditSaving(false))
  }
  const [termDate, setTermDate] = useState(new Date().toISOString().slice(0,10))
  // ⛔ освобождава имота по подразбиране — обявата на вече публикуван имот лъсва
  // сама. Отметката е тук, а не в скрита настройка, защото каталогът е публичен.
  const [termRelease, setTermRelease] = useState(true)
  // ↩️ Възстановяване на прекратен договор — прекратяването е презаписало
  // крайната дата с деня на натискане, затова тя се пита наново.
  const [reinstateModal, setReinstateModal] = useState(null)
  const [reinstateDate, setReinstateDate] = useState('')
  const [annexModal, setAnnexModal] = useState(null)
  const [annexForm, setAnnexForm] = useState({ annex_date: '', new_end_date: '', new_monthly_rent: '', new_currency: 'EUR', notes: '' })
  const [annexes, setAnnexes] = useState([])
  const [creatingAnnex, setCreatingAnnex] = useState(false)

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 4000)
  }

  const load = useCallback(() => {
    setLoading(true)
    const q = new URLSearchParams()
    if (filterStatus) q.set('status', filterStatus)
    if (search) q.set('q', search)
    Promise.all([
      apiFetch(`${API}/api/contracts?${q}`).then(r => r.json()),
      apiFetch(`${API}/api/contracts/templates`).then(r => r.json()),
      apiFetch(`${API}/api/properties`).then(r => r.json()),
    ]).then(([c, t, p]) => {
      setContracts(Array.isArray(c) ? c : [])
      setTemplates(Array.isArray(t) ? t : [])
      setProperties(p)
      setLoading(false)
    }).catch(e => { setLoading(false); showToast(e.message, 'error') })
  }, [API, filterStatus, search])

  // Заетите имоти се смятат от ОТДЕЛНА, нефилтрирана заявка. Списъкът
  // `contracts` горе зависи от филтъра и търсенето в интерфейса — ако се смята
  // от него, при филтър „чернови" всички имоти ще изглеждат свободни.
  const [activeByProp, setActiveByProp] = useState({})
  const loadActive = useCallback(() => {
    apiFetch(`${API}/api/contracts?status=active`)
      .then(r => r.json())
      .then(list => {
        // по имот И по вид: наемен и интернет договор съжителстват върху един имот
        const map = {}
        for (const c of (Array.isArray(list) ? list : [])) {
          if (c.property_id) (map[c.property_id] ||= {})[kindOf(c)] = c
        }
        setActiveByProp(map)
      })
      .catch(() => setActiveByProp({}))
  }, [API])
  useEffect(() => { loadActive() }, [loadActive])

  useEffect(() => { load() }, [load])
  useEffect(() => { loadDirectory() }, [])

  // Auto-fill form fields when property is selected
  const onPropertyChange = (propId) => {
    const prop = properties.find(p => p.id === Number(propId))
    if (prop) {
      setNewForm(f => ({
        ...f,
        property_id:      propId,
        property_address: prop['адрес'] || f.property_address,
        property_area:    prop['площ']  || f.property_area,
        tenant_name:      prop['наемател'] || f.tenant_name,
        tenant_phone:     prop['телефон']  || f.tenant_phone,
        tenant_email:     prop['email']    || f.tenant_email,
        monthly_rent:     (f.kind === 'интернет' ? (planPriceFor(prop.id) || f.monthly_rent) : (prop['наем'] || f.monthly_rent)),
        абонат_ток:       prop['абонат_ток']  || f.абонат_ток  || '',
        абонат_вода:      prop['абонат_вода'] || f.абонат_вода || '',
        абонат_тец:       prop['абонат_тец']  || f.абонат_тец  || '',
        абонат_вход:      prop['абонат_вход'] || f.абонат_вход || '',
      }))
    } else {
      setNewForm(f => ({ ...f, property_id: propId }))
    }
  }

  const saveTemplate = async () => {
    const fd = new FormData()
    fd.append('name', templateForm.name)
    fd.append('content', templateForm.content)
    fd.append('kind', templateForm.kind || 'наем')
    if (logoFile) fd.append('logo', logoFile)

    const url    = editingTemplate ? `${API}/api/contracts/templates/${editingTemplate.id}` : `${API}/api/contracts/templates`
    const method = editingTemplate ? 'PUT' : 'POST'
    const r = await apiFetch(url, { method, body: fd })
    const d = await r.json()
    if (d.id || d.ok) { showToast('Шаблонът е запазен'); load(); setEditingTemplate(null); setTemplateForm({ name: '', content: DEFAULT_TEMPLATE, kind: 'наем' }); setLogoFile(null) }
    else showToast('Грешка: ' + d.error, 'error')
  }

  const deleteTemplate = (t) => {
    if (!window.confirm(`Изтриване на шаблон "${t.name}"?`)) return
    apiFetch(`${API}/api/contracts/templates/${t.id}`, { method: 'DELETE' }).then(() => { load(); showToast('Изтрито') })
  }

  const createContract = () => {
    if (!newForm.template_id) { showToast('Изберете шаблон', 'error'); return }
    if (!newForm.tenant_name) { showToast('Въведете наемател', 'error'); return }
    // Интернет договор с 0 такса излиза в PDF-а като „0 €" — Конджа, 17.09
    if (newForm.kind === 'интернет' && !(Number(newForm.monthly_rent) > 0)) { showToast('Въведи месечна такса за интернет', 'error'); return }
    if (newForm.kind === 'интернет' && !String(newForm.conditions || '').trim()) { showToast('Избери абонаментен план', 'error'); return }
    setCreating(true)
    const conditions = newForm.conditions + (newForm.video_surveillance_clause ? '\n\n' + VIDEO_SURVEILLANCE_CLAUSE : '')
    apiFetch(`${API}/api/contracts`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...newForm, conditions }),
    })
      .then(r => r.json())
      .then(d => {
        setCreating(false)
        if (d.ok) { showToast(`Договор ${d.contract_number} създаден`); load(); setTab('list') }
        else showToast('Грешка: ' + d.error, 'error')
      })
      .catch(e => { setCreating(false); showToast(e.message, 'error') })
  }

  // Активиране — модал вместо верига от confirm(): наемна фактура + депозитна
  // фактура (с ДДС по подразбиране — решението на Иво от 14.09) с отметки.
  const [actModal, setActModal] = useState(null)
  const [actOpts, setActOpts] = useState({ issue_invoice: true, issue_deposit: true, deposit_with_vat: true, send_email: false })
  const [activating, setActivating] = useState(false)

  // Интернет договор: ДОСТАВЧИК е винаги фирмата (издателят), не физическо лице
  useEffect(() => {
    if (newForm.kind === 'интернет' && newForm.landlord_type !== 'дружество') setNewForm(f => ({ ...f, landlord_type: 'дружество', deposit: '', delivery_date: '', video_surveillance_clause: false }))
  }, [newForm.kind])

  const activateContract = (c) => {
    const isNet = kindOf(c) === 'интернет'
    // Изпращането е изключено по подразбиране — тръгва само ако Иво го избере.
    setActOpts({ issue_invoice: !isNet, issue_deposit: !isNet && Number(c.deposit) > 0, deposit_with_vat: true, send_email: false })
    setActModal(c)
  }

  const doActivate = () => {
    const c = actModal
    setActivating(true)
    apiFetch(`${API}/api/contracts/${c.id}/activate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        issue_invoice: actOpts.issue_invoice,
        issue_deposit_invoice: actOpts.issue_deposit,
        deposit_with_vat: actOpts.deposit_with_vat,
        send_invoice_email: actOpts.send_email,
      }),
    })
      .then(r => r.json())
      .then(d => {
        if (!d.ok) return showToast('Грешка: ' + d.error, 'error')
        let msg = 'Договорът е активен — портфолиото е обновено'
        if (d.tenant_account?.created) msg += d.tenant_account.email_sent ? ' • покана изпратена на наемателя' : ' • профил създаден (email не е изпратен)'
        if (d.invoice?.invoice_number) msg += ` • фактура № ${d.invoice.invoice_number} издадена`
        else if (d.invoice?.skipped === 'duplicate') msg += ' • фактура за месеца вече съществува'
        if (d.deposit_invoice?.invoice_number && !d.deposit_invoice.skipped) msg += ` • депозит № ${d.deposit_invoice.invoice_number} издадена`
        else if (d.deposit_invoice?.skipped === 'duplicate') msg += ` • депозитът вече е фактуриран (№ ${d.deposit_invoice.invoice_number})`
        else if (d.deposit_invoice?.skipped) msg += ' • депозитната фактура не е издадена (' + d.deposit_invoice.skipped + ')'
        const sent = [d.invoice, d.deposit_invoice].filter(x => x?.sent).length
        const failed = [d.invoice, d.deposit_invoice].find(x => x && x.sent === false)
        if (sent) msg += ` • изпратена на ${d.invoice?.sent_to || d.deposit_invoice?.sent_to}`
        if (failed) msg += ` • НЕ е изпратена: ${failed.send_error}`
        showToast(msg, failed ? 'error' : 'success')
        setActModal(null)
        load()
      })
      .catch(e => showToast('Грешка: ' + e.message, 'error'))
      .finally(() => setActivating(false))
  }

  const inviteTenant = (c) => {
    if (!window.confirm(`Изпращане на нова покана с временна парола до ${c.tenant_email}?`)) return
    apiFetch(`${API}/api/contracts/${c.id}/invite-tenant`, { method: 'POST' })
      .then(r => r.json())
      .then(d => d.ok ? showToast(`Покана изпратена — потребител ${d.username}`) : showToast('Грешка: ' + d.error, 'error'))
  }

  // PDF-ът се пише веднъж при създаване. Поправка в текста (бланка или код)
  // не стига до вече издадените договори, докато не се генерират наново.
  const [regenerating, setRegenerating] = useState(null)
  const regenerate = (c) => {
    if (!confirm(`Да се генерира ли наново PDF-ът на ${c.contract_number}?

Старият файл се заменя. Подписаният екземпляр (ако е качен) не се пипа.`)) return
    setRegenerating(c.id)
    apiFetch(`${API}/api/contracts/${c.id}/regenerate`, { method: 'POST' })
      .then(r => r.json())
      .then(d => {
        setRegenerating(null)
        if (d.ok) { showToast(`${c.contract_number} — PDF-ът е генериран наново`); load() }
        else showToast('Грешка: ' + (d.error || 'неизвестна'), 'error')
      })
      .catch(e => { setRegenerating(null); showToast('Грешка: ' + e.message, 'error') })
  }

  const sendContract = (c) => {
    const email = c.tenant_email || window.prompt('Въведете email адрес на наемателя:')
    if (!email) return
    setSending(c.id)
    apiFetch(`${API}/api/contracts/${c.id}/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })
      .then(r => r.json())
      .then(d => { setSending(null); d.ok ? (showToast('Договорът е изпратен'), load()) : showToast('Грешка: ' + d.error, 'error') })
      .catch(e => { setSending(null); showToast(e.message, 'error') })
  }

  const sendContractKontrolisi = (c) => {
    setSendingKontrolisi(c.id)
    apiFetch(`${API}/api/contracts/${c.id}/send-kontrolisi`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
      .then(r => r.json())
      .then(d => { setSendingKontrolisi(null); d.ok ? showToast('Изпратено към Kontrolisi') : showToast('Грешка: ' + d.error, 'error') })
      .catch(e => { setSendingKontrolisi(null); showToast(e.message, 'error') })
  }

  // Казва какво ТОЧНО е станало с обявата. Мълчаливото „Прекратен" остава, когато
  // няма какво да се каже; иначе обещава каталог, който няма да покаже нищо
  // (имот без published си стои скрит).
  const terminationToast = (listing) => {
    if (!listing || !listing.released) {
      if (listing && listing.reason === 'other_active_contract') {
        return ['Договорът е прекратен. Имотът остава зает — има друг действащ договор.', 'success']
      }
      return ['Договорът е прекратен', 'success']
    }
    if (!listing.published) {
      return ['Договорът е прекратен. Имотът е свободен — пусни обявата от 🏢 Имоти.', 'success']
    }
    return listing.photos
      ? ['Договорът е прекратен — обявата е в каталога', 'success']
      : ['Договорът е прекратен — обявата е в каталога, но е без снимки.', 'success']
  }

  const terminateContract = () => {
    apiFetch(`${API}/api/contracts/${termModal.id}/terminate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      // Само наемният договор освобождава имота. Интернет договорът остава както
      // беше — таксата не е наем и прекратяването му не значи, че имотът се дава.
      body: JSON.stringify({ end_date: termDate, release_listing: kindOf(termModal) === 'наем' && termRelease }),
    })
      .then(r => r.json())
      .then(d => {
        if (!d.ok) return showToast(d.error, 'error')
        setTermModal(null)
        showToast(...terminationToast(d.listing))
        load()
      })
  }

  const reinstate = () => {
    apiFetch(`${API}/api/contracts/${reinstateModal.id}/reinstate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ end_date: reinstateDate }),
    })
      .then(r => r.json())
      .then(d => { d.ok ? (setReinstateModal(null), showToast('Договорът е действащ отново'), load()) : showToast(d.error, 'error') })
      .catch(e => showToast(e.message, 'error'))
  }

  const deleteContract = (c) => {
    if (!window.confirm(`Изтриване на договор ${c.contract_number}?`)) return
    apiFetch(`${API}/api/contracts/${c.id}`, { method: 'DELETE' }).then(() => { load(); showToast('Изтрито') })
  }

  const openAnnex = (c) => {
    setAnnexModal(c)
    // Default: extend 1 year from current end_date or today
    const base = c.end_date || new Date().toISOString().slice(0,10)
    const d = new Date(base)
    d.setFullYear(d.getFullYear() + 1)
    const newEnd = d.toISOString().slice(0,10)
    setAnnexForm({
      annex_date: new Date().toISOString().slice(0,10),
      new_end_date: newEnd,
      new_monthly_rent: c.monthly_rent || '',
      new_currency: c.currency || 'EUR',
      notes: '',
    })
    apiFetch(`${API}/api/contracts/${c.id}/annexes`).then(r => r.json()).then(setAnnexes)
  }

  const createAnnex = () => {
    setCreatingAnnex(true)
    apiFetch(`${API}/api/contracts/${annexModal.id}/annexes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(annexForm),
    })
      .then(r => r.json())
      .then(async d => {
        setCreatingAnnex(false)
        if (d.ok) {
          showToast(`Анекс ${d.annex_number} създаден`)
          // Авто-изпращане към наемателя, ако е чекнато
          if (annexSendAfter && d.id) {
            const sr = await apiFetch(`${API}/api/contracts/${annexModal.id}/annexes/${d.id}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
            const sd = await sr.json()
            showToast(sr.ok ? '✉️ Анексът е изпратен на наемателя' : 'Анексът е създаден, но: ' + (sd.error || 'изпращането не мина'), sr.ok ? 'success' : 'error')
          }
          apiFetch(`${API}/api/contracts/${annexModal.id}/annexes`).then(r => r.json()).then(setAnnexes)
          load()
        } else showToast('Грешка: ' + d.error, 'error')
      })
      .catch(e => { setCreatingAnnex(false); showToast(e.message, 'error') })
  }

  const [annexSendAfter, setAnnexSendAfter] = useState(false)
  const [annexUploadBusy, setAnnexUploadBusy] = useState(false)

  // Подписан екземпляр — модал за качване/замяна/премахване (без prompt/confirm)
  const [signedModal, setSignedModal] = useState(null)
  const [signedDate, setSignedDate] = useState(new Date().toISOString().slice(0, 10))
  const [signedBusy, setSignedBusy] = useState(false)
  const [signedConfirmRemove, setSignedConfirmRemove] = useState(false)

  const openSigned = (c) => {
    setSignedModal(c)
    setSignedDate(c.signed_at || new Date().toISOString().slice(0, 10))
    setSignedConfirmRemove(false)
  }

  const openFile = (url) => apiFetch(url).then(r => r.blob()).then(b => window.open(URL.createObjectURL(b), '_blank'))

  const uploadSigned = async (fileList) => {
    const files = await shrinkAll(fileList)
    if (!files.length) return
    setSignedBusy(true)
    const fd = new FormData()
    for (const f of files) fd.append('files', f)
    fd.append('signed_at', signedDate)
    try {
      const r = await apiFetch(`${API}/api/contracts/${signedModal.id}/signed`, { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) { showToast('Грешка: ' + (d.error || ''), 'error'); return }
      showToast('✍️ Подписаният екземпляр е запазен')
      const upd = { ...signedModal, signed_pdf_path: d.signed_pdf_path, signed_at: d.signed_at }
      setSignedModal(upd)
      setContracts(cs => cs.map(x => x.id === upd.id ? upd : x))
    } catch (e) { showToast('Грешка: ' + e.message, 'error') }
    finally { setSignedBusy(false) }
  }

  const removeSigned = async () => {
    setSignedBusy(true)
    try {
      const r = await apiFetch(`${API}/api/contracts/${signedModal.id}/signed`, { method: 'DELETE' })
      if (!r.ok) { const d = await r.json(); showToast('Грешка: ' + (d.error || ''), 'error'); return }
      const upd = { ...signedModal, signed_pdf_path: null, signed_at: null }
      setSignedModal(upd); setSignedConfirmRemove(false)
      setContracts(cs => cs.map(x => x.id === upd.id ? upd : x))
      showToast('Подписаният екземпляр е премахнат')
    } finally { setSignedBusy(false) }
  }

  const sendAnnex = async (a) => {
    let email = annexModal.tenant_email
    if (!email) { email = window.prompt('Договорът няма имейл — въведи имейл на наемателя:') ; if (!email) return }
    if (!window.confirm(`Изпращане на анекс ${a.annex_number} до ${email}?`)) return
    const r = await apiFetch(`${API}/api/contracts/${annexModal.id}/annexes/${a.id}/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(annexModal.tenant_email ? {} : { email }),
    })
    const d = await r.json()
    showToast(r.ok ? '✉️ Изпратено' : 'Грешка: ' + (d.error || ''), r.ok ? 'success' : 'error')
  }

  const uploadOldAnnex = async (fileList) => {
    const files = Array.from(fileList || [])
    if (!files.length) return
    setAnnexUploadBusy(true)
    const fd = new FormData()
    for (const f of files) fd.append('files', f)
    const dateStr = window.prompt('Дата на анекса (ГГГГ-ММ-ДД), или празно за днес:') || ''
    if (dateStr) fd.append('annex_date', dateStr)
    const r = await apiFetch(`${API}/api/contracts/${annexModal.id}/annexes/upload`, { method: 'POST', body: fd })
    const d = await r.json()
    setAnnexUploadBusy(false)
    if (r.ok) {
      showToast(`Архивен анекс ${d.annex_number} качен`)
      apiFetch(`${API}/api/contracts/${annexModal.id}/annexes`).then(r2 => r2.json()).then(setAnnexes)
    } else showToast('Грешка: ' + (d.error || ''), 'error')
  }

  const deleteAnnex = (a) => {
    if (!window.confirm(`Изтриване на анекс ${a.annex_number}?`)) return
    apiFetch(`${API}/api/contracts/${annexModal.id}/annexes/${a.id}`, { method: 'DELETE' })
      .then(() => setAnnexes(ax => ax.filter(x => x.id !== a.id)))
  }

  return (
    <div className="fin-surface">
      {toast && (
        <div className={`fixed top-4 right-4 z-50 px-5 py-3 rounded-xl shadow-lg text-white text-sm font-medium ${toast.type === 'error' ? 'bg-red-600' : 'bg-green-600'}`}>
          {toast.msg}
        </div>
      )}

      {/* Header tabs */}
      <div className="iv-mast mb-5">
        <div>
          {/* Жива бройка: активни + колко изтичат до 60 дни */}
          <div className="iv-mast-eyebrow">
            {(() => {
              // само наемните — интернет договорите имат свой брояч в сегмента
              const active = contracts.filter(c => c.status === 'active' && kindOf(c) === 'наем')
              const soon = active.filter(c => {
                if (!c.end_date) return false
                const d = Math.ceil((new Date(c.end_date) - Date.now()) / 86400000)
                return d >= 0 && d <= 60
              })
              const a = `${active.length} ${active.length === 1 ? 'активен' : 'активни'}`
              return soon.length ? `${a} · ${soon.length} за подновяване` : a
            })()}
          </div>
          <h2 className="iv-mast-title">Договори</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          {[['list','📁 Архив'],['new','+ Нов договор'],['upload','📎 Качи съществуващ'],['templates','📝 Шаблони']].filter(([t]) => !ro || t === 'list').map(([t,l]) => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2 text-sm font-medium rounded-lg ${tab===t ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'}`}>
              {l}
            </button>
          ))}
        </div>
      </div>

      {/* ── UPLOAD TAB — архив на съществуващ (подписан) договор ─── */}
      {tab === 'upload' && (
        <div className="bg-white rounded-xl shadow border border-gray-100 p-6 max-w-3xl">
          <h3 className="text-lg font-bold text-gray-800 mb-1">📎 Качи съществуващ договор</h3>
          <p className="text-sm text-gray-500 mb-4">
            PDF, Word (.docx) или снимки от телефона (заедно с протокола, ако е в същия файл). AI разчита данните —
            преглеждаш, избираш имота и запазваш. Договорът влиза в архива, а данните на наемателя се актуализират.
          </p>

          {!scanResult ? (
            <>
              <input type="file" multiple accept=".pdf,.docx,image/*"
                onChange={e => setScanFiles(Array.from(e.target.files || []))}
                className="block w-full text-sm text-gray-600 file:mr-3 file:px-4 file:py-2 file:rounded-lg file:border-0 file:bg-blue-50 file:text-blue-700 file:font-semibold hover:file:bg-blue-100 mb-4" />
              {scanFiles.length > 0 && (
                <div className="text-xs text-gray-500 mb-3">{scanFiles.length} файл(а): {scanFiles.map(f => f.name).join(', ')}</div>
              )}
              <button onClick={scanExtract} disabled={scanBusy || !scanFiles.length}
                className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
                {scanBusy ? '🔍 Разчитане… (10–30 сек)' : '🔍 Разчети договора'}
              </button>
            </>
          ) : (
            <>
              <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-2.5 mb-4 text-sm text-green-800">
                ✓ Разчетено — прегледай и коригирай преди запис
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
                {[['tenant_name','Наемател *'],['tenant_egn','ЕГН'],['tenant_lk','Лична карта №'],['tenant_lk_date','ЛК издадена на'],
                  ['tenant_phone','Телефон'],['tenant_email','Имейл'],['tenant_address','Адрес на наемателя'],['property_address','Адрес на имота'],
                  ['monthly_rent','Наем/мес'],['currency','Валута (BGN/EUR)'],['deposit','Депозит'],['payment_day','Плащане до число'],
                  ['start_date','От дата'],['end_date','До дата'],['абонат_ток','Абонат № ток'],['абонат_вода','Абонат № вода'],
                  ['абонат_газ','Абонат № газ'],['абонат_тец','Абонат № ТЕЦ']].map(([k, label]) => (
                  <div key={k}>
                    <label className="block text-xs text-gray-500 mb-1">{label}</label>
                    <input value={scanResult.extracted[k] ?? ''} onChange={e => setExtractedField(k, e.target.value)}
                      className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
                  </div>
                ))}
              </div>

              <div className="mb-3">
                <label className="block text-xs text-gray-500 mb-1">Свържи с имот</label>
                <select value={scanPropId} onChange={e => setScanPropId(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400">
                  <option value="">— без връзка с имот —</option>
                  {properties.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.адрес}{p.наемател ? ` · ${p.наемател}` : ''}{scanResult.suggested_property?.id === p.id ? '  ⭐ предложено' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2 text-sm text-gray-700 mb-5 cursor-pointer">
                <input type="checkbox" checked={scanUpdateProp} onChange={e => setScanUpdateProp(e.target.checked)} />
                Актуализирай данните на имота (наемател, имейл, телефон, абонатни номера)
              </label>

              <div className="flex gap-2">
                <button onClick={scanApply} disabled={scanBusy || !scanResult.extracted.tenant_name}
                  className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-green-600 text-white hover:bg-green-700 disabled:opacity-50">
                  {scanBusy ? 'Запис…' : '💾 Запази в архива'}
                </button>
                <button onClick={() => { setScanResult(null); setScanFiles([]) }}
                  className="px-4 py-2.5 rounded-lg text-sm text-gray-600 hover:bg-gray-100">Откажи</button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── LIST TAB ─────────────────────────────────────────────── */}
      {tab === 'list' && (() => { const shown = contracts.filter(c => kindOf(c) === kindTab); return (
        <div>
          {/* Вид: наемните и интернет договорите са отделни списъци със свои броячи */}
          {(() => {
            const counts = { 'наем': 0, 'интернет': 0 }
            for (const c of contracts) counts[kindOf(c)]++
            return (
              <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden text-sm mb-4">
                {Object.entries(KIND_LABELS).map(([k, { label }], i) => (
                  <button key={k} onClick={() => setKindTab(k)}
                    className={`px-4 py-1.5 ${i > 0 ? 'border-l border-gray-300' : ''} ${kindTab === k ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
                    {label} <span className={`ml-1 text-xs ${kindTab === k ? 'text-blue-100' : 'text-gray-400'}`}>{counts[k]}</span>
                  </button>
                ))}
              </div>
            )
          })()}

          {/* Filters */}
          <div className="flex flex-wrap gap-3 mb-4 items-center">
            <input type="text" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="🔍 Търси по №, наемател, адрес..."
              className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 flex-1 min-w-[200px]" />
            <div className="flex gap-1">
              {[['','Всички'],['draft','Черновa'],['active','Активни'],['terminated','Прекратени']].map(([v,l]) => (
                <button key={v} onClick={() => setFilterStatus(v)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border ${filterStatus===v ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200'}`}>
                  {l}
                </button>
              ))}
            </div>
          </div>

          {/* Summary — на телефон по три в ред и по-ниски, за да не изяждат екрана */}
          <div className="grid grid-cols-3 md:grid-cols-5 gap-2 md:gap-3 mb-4">
            {Object.entries(STATUS_LABELS).map(([st, { label, color }]) => {
              const count = shown.filter(c => c.status === st).length
              return (
                <div key={st} className="bg-white rounded-xl border border-gray-200 p-2 md:p-3 text-center">
                  <span className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${color}`}>{label}</span>
                  <div className="text-xl md:text-2xl font-bold text-gray-800 mt-1">{count}</div>
                </div>
              )
            })}
            {/* Активни договори без качен подписан екземпляр — какво още липсва в архива */}
            {(() => {
              const missing = shown.filter(c => c.status === 'active' && !c.signed_pdf_path).length
              return (
                <div className={`rounded-xl border p-2 md:p-3 text-center ${missing ? 'bg-amber-50 border-amber-200' : 'bg-white border-gray-200'}`}
                  title="Активни договори, за които няма качен подписан екземпляр">
                  <span className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${missing ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-700'}`}>✍️ Без подписан</span>
                  <div className={`text-xl md:text-2xl font-bold mt-1 ${missing ? 'text-amber-700' : 'text-gray-800'}`}>{missing}</div>
                </div>
              )
            })()}
          </div>

          {loading ? <div className="text-center py-12 text-gray-400">Зарежда...</div> :
           shown.length === 0 ? (
            <div className="bg-gray-50 rounded-xl border border-gray-200 p-10 text-center text-gray-400">
              <div className="text-4xl mb-2">{kindTab === 'интернет' ? '🌐' : '📋'}</div>
              <div>{kindTab === 'интернет' ? 'Няма интернет договори. Шаблон „🌐 Договор за интернет" → „+ Нов договор".' : 'Няма договори. Натиснете "+ Нов договор".'}</div>
            </div>
          ) : (<>
            {/* Телефон (под 900px): таблицата с 9 колони беше отрязана (overflow-hidden)
                и статусът, периодът и бутоните не се виждаха. Тук всеки договор е
                карта; честите действия са отгоре, останалите — зад „⋯“. Пращането
                по имейл и към Kontrolisi пита преди да тръгне. */}
            <div className="space-y-2 min-[900px]:hidden">
              {shown.map(c => {
                const st = STATUS_LABELS[c.status] || STATUS_LABELS.draft
                const isNet = kindOf(c) === 'интернет'
                const more = cardMore === c.id
                const btn = 'inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg text-sm font-medium border whitespace-nowrap disabled:opacity-50'
                const phone = String(c.tenant_phone || '').trim()
                const tel = (phone.split(/[,;/]|\sили\s/)[0] || '').replace(/[^\d+]/g, '')
                const openBlob = (url) => apiFetch(url).then(r => r.blob()).then(b => window.open(URL.createObjectURL(b), '_blank'))
                return (
                  <div key={c.id} className="bg-white rounded-xl shadow-sm border border-gray-100 p-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-xs font-bold text-blue-700">{c.contract_number}</span>
                          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${st.color}`}>{st.label}</span>
                        </div>
                        <div className="font-semibold text-gray-800 mt-1 break-words">{c.tenant_name || '—'}</div>
                        <div className="text-sm text-gray-500 break-words">{c.property_address || '—'}</div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-bold text-blue-700 whitespace-nowrap tabular-nums">
                          {Number(c.monthly_rent || 0).toLocaleString('bg-BG')} {c.currency}
                        </div>
                        <div className="text-[11px] text-gray-400">{isNet ? 'такса/мес' : 'наем/мес'}</div>
                      </div>
                    </div>

                    <div className="text-sm text-gray-600 mt-2 tabular-nums">
                      {fmtDate(c.start_date)}{c.end_date ? ` → ${fmtDate(c.end_date)}` : ' → безсрочен'}
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1 text-xs flex-wrap">
                      {c.sent_at
                        ? <span className="text-green-600">✉ изпратен {fmtDate(c.sent_at)}</span>
                        : <span className="text-gray-400">неизпратен</span>}
                      {c.signed_pdf_path
                        ? <span className="text-green-700">✍️ подписан {fmtDate(c.signed_at)}</span>
                        : c.status === 'active'
                          ? <span className="text-amber-600 font-medium">⚠️ няма подписан екземпляр</span>
                          : null}
                    </div>

                    <div className="flex flex-wrap gap-2 mt-3 pt-3 border-t border-gray-100">
                      {!ro && c.status === 'draft' && (
                        <button onClick={() => activateContract(c)} className={`${btn} flex-1 bg-green-50 border-green-300 text-green-700`}>
                          ✅ Активирай
                        </button>
                      )}
                      {/* При чернова „Активирай“ е главният бутон — тогава само иконата, за да се събере реда */}
                      <button onClick={() => openBlob(`${API}/api/contracts/${c.id}/pdf`)} title="Договор PDF" aria-label="Договор PDF"
                        className={`${btn} ${c.status === 'draft' ? '' : 'flex-1'} bg-white border-gray-200 text-gray-700`}>
                        {c.status === 'draft' ? '📄' : '📄 Договор'}
                      </button>
                      {c.status !== 'draft' && (!ro || c.signed_pdf_path) && (
                        <button onClick={() => ro ? openFile(`${API}/api/contracts/${c.id}/signed/pdf`) : openSigned(c)}
                          className={`${btn} ${c.signed_pdf_path ? 'bg-green-50 border-green-200 text-green-700' : 'bg-amber-50 border-amber-200 text-amber-700'}`}
                          title={c.signed_pdf_path ? 'Подписан екземпляр' : 'Качи подписан екземпляр'} aria-label="Подписан екземпляр">
                          ✍️
                        </button>
                      )}
                      {tel && (
                        <a href={`tel:${tel}`} className={`${btn} bg-white border-gray-200 text-gray-700`} title={`Обади се на ${phone}`} aria-label="Обади се">📞</a>
                      )}
                      <button onClick={() => setCardMore(more ? null : c.id)} aria-expanded={more} aria-label="Още действия"
                        className={`${btn} ${more ? 'bg-gray-100' : 'bg-white'} border-gray-200 text-gray-600 ml-auto`}>
                        ⋯
                      </button>
                    </div>

                    {more && (
                      <div className="grid grid-cols-2 gap-2 mt-2">
                        {!ro && <button onClick={() => { setCardMore(null); openEdit(c) }} className={`${btn} bg-gray-50 border-gray-200 text-gray-700`}>✏️ Редактирай</button>}
                        {!ro && c.status === 'draft' && (
                          <button onClick={() => { setCardMore(null); openSigned(c) }} className={`${btn} bg-amber-50 border-amber-200 text-amber-700`}>✍️ Подписан</button>
                        )}
                        {!ro && <button onClick={() => { setCardMore(null); openAnnex(c) }} className={`${btn} bg-purple-50 border-purple-200 text-purple-700`}>📎 Анекс</button>}
                        {!isNet && (
                          <button onClick={() => openBlob(`${API}/api/contracts/${c.id}/protocol/pdf`)} className={`${btn} bg-amber-50 border-amber-200 text-amber-700`}>📋 Протокол</button>
                        )}
                        {!ro && <button onClick={() => regenerate(c)} disabled={regenerating === c.id} className={`${btn} bg-gray-50 border-gray-200 text-gray-600`}>
                          {regenerating === c.id ? '…' : '🔄 Нов PDF'}
                        </button>}
                        {c.id_front_path && (
                          <button onClick={() => openBlob(`${API}/api/contracts/id-image/${c.id_front_path}`)} className={`${btn} bg-blue-50 border-blue-200 text-blue-700`}>🪪 ЛК лице</button>
                        )}
                        {c.id_back_path && (
                          <button onClick={() => openBlob(`${API}/api/contracts/id-image/${c.id_back_path}`)} className={`${btn} bg-blue-50 border-blue-200 text-blue-700`}>🪪 ЛК гръб</button>
                        )}
                        {!ro && (<>
                        <button disabled={sending === c.id}
                          onClick={() => { if (!c.tenant_email || window.confirm(`Да изпратя договор ${c.contract_number} на ${c.tenant_email}?`)) sendContract(c) }}
                          className={`${btn} bg-orange-50 border-orange-200 text-orange-700`}>
                          {sending === c.id ? '...' : '📧 Изпрати'}
                        </button>
                        <button disabled={sendingKontrolisi === c.id}
                          onClick={() => { if (window.confirm(`Да изпратя договор ${c.contract_number} към счетоводителя (Kontrolisi)?`)) sendContractKontrolisi(c) }}
                          className={`${btn} bg-purple-50 border-purple-200 text-purple-700`}>
                          {sendingKontrolisi === c.id ? '...' : '📊 Kontrolisi'}
                        </button>
                        {c.status === 'active' && c.tenant_email && (
                          <button onClick={() => inviteTenant(c)} className={`${btn} bg-blue-50 border-blue-200 text-blue-700`}>🔑 Покана</button>
                        )}
                        {c.status === 'active' && (
                          <button onClick={() => { setCardMore(null); setTermModal(c); setTermDate(new Date().toISOString().slice(0,10)); setTermRelease(true) }}
                            className={`${btn} bg-red-50 border-red-200 text-red-600`}>⛔ Прекрати</button>
                        )}
                        {c.status === 'terminated' && (
                          <button onClick={() => { setCardMore(null); setReinstateModal(c); setReinstateDate(c.end_date || '') }}
                            className={`${btn} bg-emerald-50 border-emerald-300 text-emerald-700`}>↩️ Възстанови</button>
                        )}
                        <button onClick={() => deleteContract(c)} className={`${btn} bg-red-50 border-red-200 text-red-600`}>🗑️ Изтрий</button>
                        </>)}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="bg-white rounded-xl shadow overflow-hidden max-[899px]:hidden">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    {['№','Наемател','Имот', kindTab === 'интернет' ? 'Такса/мес' : 'Наем/мес','Период','Статус','Изпратен','Подписан','Действия'].map(h => (
                      <th key={h} className="px-3 py-3 text-left text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {shown.map((c, i) => {
                    const st = STATUS_LABELS[c.status] || STATUS_LABELS.draft
                    return (
                      <tr key={c.id} className={i % 2 === 0 ? 'bg-white hover:bg-blue-50/20' : 'bg-gray-50 hover:bg-blue-50/20'}>
                        <td className="px-3 py-2 font-mono text-xs font-bold text-blue-700">{c.contract_number}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-gray-800 text-xs">{c.tenant_name}</div>
                          {c.tenant_phone && <div className="text-gray-400 text-xs">{c.tenant_phone}</div>}
                        </td>
                        <td className="px-3 py-2 text-xs text-gray-600 max-w-[120px] truncate">{c.property_address}</td>
                        <td className="px-3 py-2 text-xs font-medium text-blue-700 whitespace-nowrap">
                          {Number(c.monthly_rent||0).toLocaleString('bg-BG')} {c.currency}
                        </td>
                        <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">
                          {fmtDate(c.start_date)}{c.end_date ? ` → ${fmtDate(c.end_date)}` : ' →'}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${st.color}`}>{st.label}</span>
                        </td>
                        <td className="px-3 py-2 text-xs">
                          {c.sent_at ? <span className="text-green-600">✅ {fmtDate(c.sent_at)}</span> : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="px-3 py-2 text-xs whitespace-nowrap">
                          {c.signed_pdf_path ? (
                            <button onClick={() => openFile(`${API}/api/contracts/${c.id}/signed/pdf`)}
                              className="text-green-700 hover:underline" title="Отвори подписания екземпляр">✍️ {fmtDate(c.signed_at)}</button>
                          ) : c.status === 'active' ? (
                            ro ? <span className="text-amber-600">⚠️ няма</span>
                              : <button onClick={() => openSigned(c)} className="text-amber-600 hover:underline" title="Качи подписания екземпляр">⚠️ няма</button>
                          ) : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="flex gap-1 flex-wrap">
                            <button onClick={() => apiFetch(`${API}/api/contracts/${c.id}/pdf`).then(r => r.blob()).then(b => window.open(URL.createObjectURL(b), '_blank'))}
                              className="px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded" title="Договор PDF">📄</button>
                            {kindOf(c) !== 'интернет' && <button onClick={() => apiFetch(`${API}/api/contracts/${c.id}/protocol/pdf`).then(r => r.blob()).then(b => window.open(URL.createObjectURL(b), '_blank'))}
                              className="px-2 py-1 text-xs bg-amber-50 border border-amber-200 text-amber-700 hover:bg-amber-100 rounded" title="Приемо-предавателен протокол PDF">📋</button>}
                            {!ro && <button onClick={() => regenerate(c)} disabled={regenerating === c.id}
                              title="Генерира PDF-а наново по текущата бланка и данни. Старият файл се заменя."
                              className="px-2 py-1 text-xs bg-gray-50 border border-gray-200 text-gray-600 hover:bg-gray-100 rounded disabled:opacity-40">
                              {regenerating === c.id ? '…' : '🔄'}</button>}
                            {c.id_front_path && (
                              <button onClick={() => apiFetch(`${API}/api/contracts/id-image/${c.id_front_path}`).then(r => r.blob()).then(b => window.open(URL.createObjectURL(b), '_blank'))}
                                className="px-2 py-1 text-xs bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 rounded" title="Лична карта — лице">🪪</button>
                            )}
                            {c.id_back_path && (
                              <button onClick={() => apiFetch(`${API}/api/contracts/id-image/${c.id_back_path}`).then(r => r.blob()).then(b => window.open(URL.createObjectURL(b), '_blank'))}
                                className="px-2 py-1 text-xs bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 rounded" title="Лична карта — гръб">🪪↩</button>
                            )}
                            {!ro && (<>
                            <button onClick={() => sendContract(c)} disabled={sending===c.id}
                              className="px-2 py-1 text-xs bg-orange-50 border border-orange-200 text-orange-700 hover:bg-orange-100 rounded disabled:opacity-50" title="Изпрати по мейл">
                              {sending===c.id ? '...' : '📧'}
                            </button>
                            <button onClick={() => sendContractKontrolisi(c)} disabled={sendingKontrolisi===c.id}
                              className="px-2 py-1 text-xs bg-purple-50 border border-purple-200 text-purple-700 hover:bg-purple-100 rounded disabled:opacity-50" title="Изпрати към счетоводителя (Kontrolisi)">
                              {sendingKontrolisi===c.id ? '...' : '📊'}
                            </button>
                            {c.status === 'draft' && (
                              <button onClick={() => activateContract(c)}
                                className="px-2 py-1 text-xs bg-green-50 border border-green-300 text-green-700 hover:bg-green-100 rounded" title="Активирай">
                                ✅
                              </button>
                            )}
                            {c.status === 'active' && (
                              <button onClick={() => { setTermModal(c); setTermDate(new Date().toISOString().slice(0,10)); setTermRelease(true) }}
                                className="px-2 py-1 text-xs bg-red-50 border border-red-200 text-red-600 hover:bg-red-100 rounded" title="Прекрати">
                                ⛔
                              </button>
                            )}
                            {c.status === 'terminated' && (
                              <button onClick={() => { setReinstateModal(c); setReinstateDate(c.end_date || '') }}
                                className="px-2 py-1 text-xs bg-emerald-50 border border-emerald-300 text-emerald-700 hover:bg-emerald-100 rounded" title="Възстанови (върни като действащ)">
                                ↩️
                              </button>
                            )}
                            {c.status === 'active' && c.tenant_email && (
                              <button onClick={() => inviteTenant(c)}
                                className="px-2 py-1 text-xs bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 rounded" title="Изпрати покана за tenant портал (нова парола)">
                                🔑
                              </button>
                            )}
                            <button onClick={() => openSigned(c)}
                              className={`px-2 py-1 text-xs rounded border ${c.signed_pdf_path ? 'bg-green-50 border-green-200 text-green-700 hover:bg-green-100' : 'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100'}`}
                              title={c.signed_pdf_path ? 'Подписан екземпляр' : 'Качи подписан екземпляр'}>✍️</button>
                            <button onClick={() => openEdit(c)}
                              className="px-2 py-1 text-xs bg-gray-50 border border-gray-200 text-gray-700 hover:bg-gray-100 rounded" title="Редактирай (такса, дати, контакт) — генерира нов PDF">✏️</button>
                            <button onClick={() => openAnnex(c)}
                              className="px-2 py-1 text-xs bg-purple-50 border border-purple-200 text-purple-700 hover:bg-purple-100 rounded" title="Анекс">📎</button>
                            <button onClick={() => deleteContract(c)}
                              className="px-2 py-1 text-xs bg-red-50 border border-red-200 text-red-600 hover:bg-red-100 rounded">🗑️</button>
                            </>)}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>)}
        </div>
      ) })()}

      {/* ── NEW CONTRACT TAB ─────────────────────────────────────── */}
      {tab === 'new' && (
        <div className="max-w-3xl">
          {templates.length === 0 ? (
            <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-6 text-center">
              <div className="text-2xl mb-2">📝</div>
              <div className="text-yellow-800 font-medium">Първо създайте шаблон в таб "Шаблони"</div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Template & property */}
              <div className="bg-white rounded-xl shadow border border-gray-100 p-5">
                <h3 className="font-bold text-gray-800 mb-3">Основни</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Шаблон *</label>
                    <select value={newForm.template_id} onChange={e => { const t = templates.find(x => String(x.id) === e.target.value); setNewForm(f=>({...f,template_id:e.target.value, kind: t ? kindOf(t) : f.kind})) }}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                      <option value="">— Изберете шаблон —</option>
                      {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Имот (по желание)</label>
                    {(() => {
                      // Имот с ДЕЙСТВАЩ договор не може да се избере — иначе се
                      // стига до два договора върху един имот. Показваме го, но
                      // заключен и с номера на съществуващия договор: ако просто
                      // изчезне, изглежда като че имотът липсва от системата.
                      // Подновяване минава през анекс, не през нов договор.
                      const takenBy = p => activeByProp[p.id]?.[newForm.kind || 'наем']
                      const free  = properties.filter(p => !takenBy(p))
                      const taken = properties.filter(p => takenBy(p))
                      return (
                        <select value={newForm.property_id} onChange={e => onPropertyChange(e.target.value)}
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                          <option value="">— Изберете имот —</option>
                          {free.map(p => <option key={p.id} value={p.id}>#{p.id} {p['адрес']}</option>)}
                          {taken.length > 0 && (
                            <optgroup label="── С действащ договор — не могат да се избират ──">
                              {taken.map(p => (
                                <option key={p.id} value={p.id} disabled>
                                  #{p.id} {p['адрес']} · договор {takenBy(p).contract_number || takenBy(p).id}
                                  {takenBy(p).tenant_name ? ` · ${takenBy(p).tenant_name}` : ''}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      )
                    })()}
                    {properties.length > 0 && properties.every(p => activeByProp[p.id]?.[newForm.kind || 'наем']) && (
                      <div className="text-xs text-amber-700 mt-1">
                        Всички имоти имат действащ договор. За подновяване направи анекс към съществуващия.
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Вид договор — идва от шаблона; интернетът не пипа наема на имота */}
              <div className={`rounded-xl border p-4 ${newForm.kind === 'интернет' ? 'bg-blue-50 border-blue-200' : 'bg-white border-gray-100 shadow'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-gray-600 mr-1">Вид договор</span>
                  {Object.entries(KIND_LABELS).map(([k, { label }]) => (
                    <button key={k} type="button" onClick={() => setNewForm(f => ({ ...f, kind: k }))}
                      className={`px-3 py-1 text-xs font-medium rounded-lg border ${(newForm.kind || 'наем') === k ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200'}`}>
                      {label}
                    </button>
                  ))}
                </div>
                {newForm.kind === 'интернет' && (
                  <div className="text-xs text-blue-800 mt-2">
                    🌐 Sky е доставчик на интернет. Таксата по-долу е за интернет, не наем — при активиране не влиза в наема на имота, не пуска наемна фактура и може да съжителства с действащ наемен договор върху същия имот.
                  </div>
                )}
              </div>

              {/* Landlord */}
              <div className="bg-white rounded-xl shadow border border-gray-100 p-5">
                <h3 className="font-bold text-gray-800 mb-3">Наемодател</h3>
                <div className="mb-3">
                  <label className="block text-xs font-medium text-gray-600 mb-1">Страна по договора</label>
                  <div className="flex gap-3">
                    {[['физическо','👤 Физическо лице'],['дружество','🏢 Дружество']].map(([val,lbl]) => (
                      <label key={val} className={`flex items-center gap-2 px-4 py-2 rounded-lg border cursor-pointer text-sm font-medium transition-colors ${newForm.landlord_type===val ? 'bg-blue-50 border-blue-500 text-blue-800' : 'bg-white border-gray-300 text-gray-700 hover:border-blue-300'}`}>
                        <input type="radio" name="landlord_type" value={val} checked={newForm.landlord_type===val}
                          onChange={e => setNewForm(f => ({
                            ...f,
                            landlord_type: e.target.value,
                            // При „дружество“ данните идват от издателя; личните на
                            // физлицето не бива да остават закачени за договора.
                            ...(e.target.value === 'дружество'
                              ? { landlord_name: '', landlord_egn: '', landlord_address: '', landlord_lk: '', landlord_lk_date: '' }
                              : {}),
                          }))} className="hidden" />
                        {lbl}
                      </label>
                    ))}
                  </div>
                </div>
                {newForm.landlord_type === 'физическо' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3 p-3 bg-blue-50 rounded-lg">
                    <div className="md:col-span-2">
                      <label className="block text-xs font-medium text-gray-600 mb-1">Трите имена</label>
                      <input type="text" value={newForm.landlord_name} onChange={e=>setNewForm(f=>({...f,landlord_name:e.target.value}))}
                        placeholder="Иван Иванов Иванов"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">ЕГН</label>
                      <input type="text" value={newForm.landlord_egn} onChange={e=>setNewForm(f=>({...f,landlord_egn:e.target.value}))}
                        placeholder="8001011234"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Адрес по лична карта</label>
                      <input type="text" value={newForm.landlord_address} onChange={e=>setNewForm(f=>({...f,landlord_address:e.target.value}))}
                        placeholder="гр. София, ж.к. …"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Номер на ЛК</label>
                      <input type="text" value={newForm.landlord_lk} onChange={e=>setNewForm(f=>({...f,landlord_lk:e.target.value}))}
                        placeholder="123456789"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Дата на издаване на ЛК</label>
                      <input type="text" value={newForm.landlord_lk_date} onChange={e=>setNewForm(f=>({...f,landlord_lk_date:e.target.value}))}
                        placeholder="01.01.2020"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
                    </div>
                    <div className="md:col-span-2 text-xs text-blue-700 bg-blue-100 rounded px-2 py-1.5">
                      💵 Наемът се плаща <strong>в брой</strong>. Банковата сметка в Настройки е на дружеството и не влиза в този договор.
                    </div>
                  </div>
                )}
                {newForm.landlord_type === 'дружество' && (
                  <div className="mt-3 p-3 bg-green-50 rounded-lg text-xs text-green-700">
                    Ще се използват данните на дружеството от <strong>Настройки → Данни на издателя</strong> (име, ЕИК, адрес, МОЛ, IBAN)
                  </div>
                )}
              </div>

              {/* Tenant */}
              <div className="bg-white rounded-xl shadow border border-gray-100 p-5">
                <h3 className="font-bold text-gray-800 mb-3">Наемател</h3>

                {/* Указател на наематели — избор на съществуващ + запазване */}
                <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-xs font-semibold text-emerald-900 mb-1">📇 Избери от указателя</label>
                    <select defaultValue="" onChange={e => { applyParty(e.target.value); e.target.value = '' }}
                      className="w-full border border-emerald-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500">
                      <option value="">— нов наемател —</option>
                      {directory.map(p => <option key={p.id} value={p.id}>{p.name}{p.egn ? ` (${p.egn})` : ''}</option>)}
                    </select>
                  </div>
                  <button type="button" onClick={saveParty} disabled={savingParty || !newForm.tenant_name}
                    className="px-3 py-2 text-sm bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg whitespace-nowrap"
                    title="Запази въведения наемател за бъдеща употреба">
                    {savingParty ? 'Запазва…' : '💾 Запази в указателя'}
                  </button>
                </div>

                {/* Авто-попълване от лична карта */}
                <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 p-3">
                  <div className="text-sm font-semibold text-blue-900 mb-2">📷 Попълни автоматично от лична карта</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
                    <label className="text-xs text-gray-600">Лице (задължително)
                      <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={e => setIdFront(e.target.files[0] || null)}
                        className="block w-full text-xs mt-1 file:mr-2 file:px-2 file:py-1 file:rounded file:border-0 file:bg-blue-100 file:text-blue-700" />
                    </label>
                    <label className="text-xs text-gray-600">Гръб (по желание)
                      <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={e => setIdBack(e.target.files[0] || null)}
                        className="block w-full text-xs mt-1 file:mr-2 file:px-2 file:py-1 file:rounded file:border-0 file:bg-blue-100 file:text-blue-700" />
                    </label>
                  </div>
                  <button type="button" onClick={extractId} disabled={extractingId || !idFront}
                    className="px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg">
                    {extractingId ? 'Извличане…' : '✨ Извлечи данните'}
                  </button>
                  {newForm.id_front_path && <span className="ml-2 text-xs text-green-700">✓ снимките са прикачени към досието</span>}
                  {idWarnings.length > 0 && (
                    <ul className="mt-2 space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900">
                      {idWarnings.map((w, i) => <li key={i}>⚠️ {w}</li>)}
                    </ul>
                  )}
                  <p className="text-[11px] text-amber-700 mt-2">⚠️ Прегледай извлечените данни (особено ЕГН и номера на документа) преди да запазиш. Номерът на българска лична карта е 9 цифри и стои на лицевата страна долу дясно; ако снимаш и гърба, той се сверява с машинно четимата зона. Снимките на ЛК се пазят към досието на договора.</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    ['tenant_name','Пълно иmе / Фирма *','Иван Иванов / Римаунт ЕООД'],
                    ['tenant_egn','ЕГН / ЕИК','8501011234'],
                    ['tenant_mol','МОЛ (за фирми)','Йото Райчев'],
                    ['tenant_address','Адрес','гр. София, ул. ...'],
                    ['tenant_phone','Телефон','+359...'],
                    ['tenant_email','Имейл','ivan@example.com'],
                    ['tenant_dob','Дата на раждане (физически лица)','01.01.1985'],
                  ].map(([k,l,ph]) => (
                    <div key={k}>
                      <label className="block text-xs font-medium text-gray-600 mb-1">{l}</label>
                      <input type="text" value={newForm[k]} onChange={e=>setNewForm(f=>({...f,[k]:e.target.value}))}
                        placeholder={ph}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  ))}
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Вид документ</label>
                    <select value={newForm.tenant_doc} onChange={e=>setNewForm(f=>({...f,tenant_doc:e.target.value}))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                      <option value="лична карта">Лична карта</option>
                      <option value="паспорт">Паспорт</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Номер на документа</label>
                    <input type="text" value={newForm.tenant_doc_number} onChange={e=>setNewForm(f=>({...f,tenant_doc_number:e.target.value}))}
                      placeholder="123456789 (9 цифри, лицева страна долу дясно)"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Дата на издаване</label>
                    <input type="text" value={newForm.tenant_doc_date} onChange={e=>setNewForm(f=>({...f,tenant_doc_date:e.target.value}))}
                      placeholder="2020-05-12"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Валиден до</label>
                    <input type="text" value={newForm.tenant_doc_valid_until} onChange={e=>setNewForm(f=>({...f,tenant_doc_valid_until:e.target.value}))}
                      placeholder="2030-05-12"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Страна на издаване</label>
                    <input type="text" value={newForm.tenant_doc_country} onChange={e=>setNewForm(f=>({...f,tenant_doc_country:e.target.value}))}
                      placeholder="България"
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                </div>
                {/* Втори ползвател. Страна по договора, солидарно отговорен —
                    затова има свой ред за подпис и свои данни в шапката. */}
                {!isNetForm && (
                  <div className={`mt-4 rounded-lg border p-3 ${newForm.tenant2_on ? "bg-violet-50 border-violet-200" : "border-gray-200"}`}>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={!!newForm.tenant2_on}
                        onChange={e => setNewForm(f => e.target.checked
                          ? { ...f, tenant2_on: true }
                          : { ...f, tenant2_on: false, tenant2_name: "", tenant2_egn: "", tenant2_address: "",
                              tenant2_phone: "", tenant2_email: "", tenant2_dob: "", tenant2_mol: "",
                              tenant2_doc_number: "", tenant2_doc_date: "", tenant2_doc_valid_until: "" })}
                        className="rounded border-gray-300 text-violet-600 focus:ring-violet-500" />
                      <span className="text-sm font-semibold text-violet-900">👥 Добави втори ползвател</span>
                    </label>
                    {!newForm.tenant2_on && (
                      <div className="text-xs text-gray-500 mt-1">
                        Когато имотът се ползва от двама — и двамата подписват и отговарят солидарно за наема.
                      </div>
                    )}
                    {newForm.tenant2_on && (
                      <>
                        <div className="mt-2 mb-3">
                          <label className="block text-xs font-semibold text-violet-900 mb-1">📇 Избери от указателя</label>
                          <select defaultValue="" onChange={e => { applyParty2(e.target.value); e.target.value = "" }}
                            className="w-full border border-violet-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-violet-500">
                            <option value="">— нов ползвател —</option>
                            {directory.map(p => <option key={p.id} value={p.id}>{p.name}{p.egn ? ` (${p.egn})` : ""}</option>)}
                          </select>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {[
                            ['tenant2_name','Пълно име *','Мария Иванова'],
                            ['tenant2_egn','ЕГН','8501011234'],
                            ['tenant2_address','Адрес','гр. София, ул. ...'],
                            ['tenant2_phone','Телефон','+359...'],
                            ['tenant2_email','Имейл','maria@example.com'],
                            ['tenant2_dob','Дата на раждане','01.01.1985'],
                            ['tenant2_doc_number','Номер на документа','123456789'],
                            ['tenant2_doc_date','Дата на издаване','2020-05-12'],
                            ['tenant2_doc_valid_until','Валиден до','2030-05-12'],
                            ['tenant2_doc_country','Страна на издаване','България'],
                          ].map(([k,l,ph]) => (
                            <div key={k}>
                              <label className="block text-xs font-medium text-gray-600 mb-1">{l}</label>
                              <input type="text" value={newForm[k] ?? ""} onChange={e=>setNewForm(f=>({...f,[k]:e.target.value}))}
                                placeholder={ph}
                                className="w-full border border-violet-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
                            </div>
                          ))}
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">Вид документ</label>
                            <select value={newForm.tenant2_doc} onChange={e=>setNewForm(f=>({...f,tenant2_doc:e.target.value}))}
                              className="w-full border border-violet-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                              <option value="лична карта">Лична карта</option>
                              <option value="паспорт">Паспорт</option>
                            </select>
                          </div>
                        </div>
                        <div className="text-[11px] text-violet-800 mt-2">
                          Вторият ползвател влиза в шапката на договора, получава свой ред за подпис
                          и се записва в указателя на контактите.
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Property details — при интернет адресът идва от имота, описание/площ не влизат в договора */}
              {!isNetForm && <div className="bg-white rounded-xl shadow border border-gray-100 p-5">
                <h3 className="font-bold text-gray-800 mb-3">Данни за имота</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    ['property_address','Адрес','гр. София, ул. ...'],
                    ['property_description','Описание','Двустаен апартамент, ет. 3'],
                    ['property_area','Площ (кв.м.)','65'],
                  ].map(([k,l,ph]) => (
                    <div key={k}>
                      <label className="block text-xs font-medium text-gray-600 mb-1">{l}</label>
                      <input type="text" value={newForm[k]} onChange={e=>setNewForm(f=>({...f,[k]:e.target.value}))}
                        placeholder={ph}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  ))}
                </div>
              </div>}

              {/* Financial & dates */}
              <div className="bg-white rounded-xl shadow border border-gray-100 p-5">
                <h3 className="font-bold text-gray-800 mb-3">{isNetForm ? '🌐 Абонамент и срок' : 'Финансови условия и срок'}</h3>
                {isNetForm && (
                  <div className="mb-3">
                    <label className="block text-xs font-medium text-gray-600 mb-1">Абонаментен план (влиза в договора като {'{{УСЛОВИЯ}}'} и в Приложение 1)</label>
                    {plansFor(newForm.property_id).length ? (
                      <select value={newForm.conditions} onChange={e => { const p = plansFor(newForm.property_id).find(x => x.name === e.target.value); setNewForm(f => ({ ...f, conditions: e.target.value, monthly_rent: p ? p.price : f.monthly_rent })) }}
                        className={`w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 ${newForm.conditions ? 'border-gray-300' : 'border-amber-400 bg-amber-50'}`}>
                        <option value="">— Изберете план —</option>
                        {plansFor(newForm.property_id).map(p => <option key={p.id} value={p.name}>{p.name} — {Number(p.price).toLocaleString('bg-BG', { minimumFractionDigits: 2 })} € / {p.duration_days} дни{p.speed_down_mbps ? ` · ${p.speed_down_mbps} Mbps` : ''}</option>)}
                      </select>
                    ) : (
                      <input type="text" value={newForm.conditions} onChange={e => setNewForm(f => ({ ...f, conditions: e.target.value }))} placeholder="напр. Net 300 + TV — 300 Mbps"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    )}
                    <div className="text-xs text-gray-400 mt-1">{newForm.property_id ? 'Плановете за избрания имот (Интернет → Планове). Изборът попълва таксата.' : 'Първо избери имот — плановете са по имот.'}</div>
                  </div>
                )}
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  {(isNetForm ? [
                    ['monthly_rent','Месечна такса (€, с ДДС)','25.98','number'],
                    ['start_date','Начална дата','','date'],
                    ['end_date','Крайна дата (обикновено = наемния договор)','','date'],
                  ] : [
                    ['monthly_rent','Наем/месец (€)','667','number'],
                    ['deposit','Депозит (€)','1334','number'],
                    ['payment_day','Ден за плащане','5','number'],
                    ['start_date','Начална дата','','date'],
                    ['end_date','Крайна дата (или празно)','','date'],
                    ['delivery_date','Дата на предаване','','date'],
                  ]).map(([k,l,ph,type]) => (
                    <div key={k}>
                      <label className="block text-xs font-medium text-gray-600 mb-1">{l}</label>
                      {/* Парите и денят не могат да са отрицателни — без min
                          стрелката и колелцето на мишката ги вкарват под нулата. */}
                      <input type={type||'text'} value={newForm[k]} onChange={e=>setNewForm(f=>({...f,[k]:e.target.value}))}
                        placeholder={ph} {...(type === 'number' ? { min: 0 } : {})}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  ))}
                </div>
                {!isNetForm && <DepositSplit form={newForm} setForm={setNewForm} />}
                {!isNetForm && <div className="mt-3">
                  <label className="block text-xs font-medium text-gray-600 mb-1">Допълнителни условия / Бележки</label>
                  <textarea value={newForm.conditions} onChange={e=>setNewForm(f=>({...f,conditions:e.target.value}))}
                    rows={2} placeholder="Допълнителни клаузи..."
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  <label className="flex items-center gap-2 mt-2 text-sm text-gray-700">
                    <input type="checkbox" checked={newForm.video_surveillance_clause}
                      onChange={e=>setNewForm(f=>({...f,video_surveillance_clause:e.target.checked}))}
                      className="w-4 h-4" />
                    📹 Клауза за видеонаблюдение (за имоти с камера — добавя GDPR текст в договора)
                  </label>
                  <div className="mt-3 p-3 bg-gray-50 rounded-lg border border-gray-200">
                    <div className="text-xs font-semibold text-gray-700 mb-2">⚡💧🔥🏢 Абонатни номера <span className="text-gray-400 font-normal">(попълват се автоматично от имота)</span></div>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        ['абонат_ток',  '⚡ Ток',          '3102846561113'],
                        ['абонат_вода', '💧 Вода',         '123456789'],
                        ['абонат_тец',  '🔥 ТЕЦ',          '987654321'],
                        ['абонат_вход', '🏢 Входна такса', '456789123'],
                      ].map(([k, l, ph]) => (
                        <div key={k}>
                          <label className="block text-xs font-medium text-gray-600 mb-1">{l}</label>
                          <input type="text" value={newForm[k] || ''} onChange={e => setNewForm(f => ({ ...f, [k]: e.target.value }))}
                            placeholder={ph}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>}
                {isNetForm && (
                  <div className="mt-3 text-xs text-gray-500">
                    Без депозит, протокол и абонатни номера — това е договор за услуга, не за имота. Плащането е предплатено през портала; при неплащане нетът спира автоматично (Чл. 3).
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button onClick={createContract} disabled={creating}
                  className="px-6 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-xl shadow">
                  {creating ? 'Генерира PDF...' : '📋 Създай договор'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── TEMPLATES TAB ────────────────────────────────────────── */}
      {tab === 'templates' && (
        <div>
          {/* Template list */}
          {templates.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
              {templates.map(t => (
                <div key={t.id} className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="font-bold text-gray-800">{t.name}</div>
                      <span className={`text-xs px-2 py-0.5 rounded-full mr-1 ${kindOf(t) === 'интернет' ? 'bg-sky-100 text-sky-700' : 'bg-gray-100 text-gray-600'}`}>{KIND_LABELS[kindOf(t)].one}</span>
                      {t.is_default && <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">По подразбиране</span>}
                      {t.logo_path && <div className="text-xs text-green-600 mt-1">✅ Лого качено</div>}
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => { setEditingTemplate(t); setTemplateForm({ name: t.name, content: t.content, kind: kindOf(t) }); setLogoFile(null) }}
                        className="text-xs px-2 py-1 bg-blue-50 border border-blue-200 text-blue-700 rounded hover:bg-blue-100">✏️ Редактирай</button>
                      <button onClick={() => deleteTemplate(t)}
                        className="text-xs px-2 py-1 bg-red-50 border border-red-200 text-red-600 rounded hover:bg-red-100">🗑️</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Template editor */}
          <div className="bg-white rounded-xl shadow border border-gray-100 p-5">
            <h3 className="font-bold text-gray-800 mb-4">
              {editingTemplate ? `✏️ Редактиране: ${editingTemplate.name}` : '+ Нов шаблон'}
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-gray-600 mb-1">Наименование</label>
                <input type="text" value={templateForm.name} onChange={e => setTemplateForm(f=>({...f,name:e.target.value}))}
                  placeholder="Стандартен договор за наем"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                <div className="flex gap-1 mt-2 items-center">
                  {Object.entries(KIND_LABELS).map(([k, { label }]) => (
                    <button key={k} type="button" onClick={() => setTemplateForm(f => ({ ...f, kind: k }))}
                      className={`px-3 py-1 text-xs font-medium rounded-lg border ${(templateForm.kind || 'наем') === k ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200'}`}>
                      {label}
                    </button>
                  ))}
                  <span className="text-xs text-gray-400 ml-1">Договорите от шаблона получават този вид</span>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Лого (PNG/JPG)</label>
                <div className="flex gap-2">
                  <button onClick={() => logoInputRef.current?.click()}
                    className="flex-1 border border-dashed border-gray-300 rounded-lg px-2 py-2 text-xs text-gray-500 hover:border-blue-400 hover:text-blue-600 text-center">
                    {logoFile ? logoFile.name : '📎 Качи лого'}
                  </button>
                  <input ref={logoInputRef} type="file" accept="image/*" className="hidden"
                    onChange={e => setLogoFile(e.target.files[0])} />
                </div>
              </div>
            </div>

            {/* Placeholder reference */}
            <details className="mb-3">
              <summary className="text-xs text-blue-600 cursor-pointer hover:underline">📖 Налични плейсхолдъри</summary>
              <div className="mt-2 grid grid-cols-2 md:grid-cols-3 gap-1">
                {PLACEHOLDER_HELP.map(([ph, desc]) => (
                  <div key={ph} className="flex items-center gap-1 text-xs">
                    <code className="bg-gray-100 px-1 rounded text-blue-700 cursor-pointer hover:bg-blue-100"
                      onClick={() => setTemplateForm(f => ({ ...f, content: f.content + ph }))}>{ph}</code>
                    <span className="text-gray-500">{desc}</span>
                  </div>
                ))}
              </div>
            </details>

            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-gray-600">
                Текст на договора (използвайте # за заглавие, ## за подзаглавие, **текст** за получер)
              </label>
              <div className="flex gap-2">
                <button onClick={() => setTemplateForm(f=>({...f, content: DEFAULT_TEMPLATE, name: f.name || 'Договор двуезичен (с чужденец)'}))}
                  className="text-xs px-2 py-1 bg-blue-50 border border-blue-200 text-blue-700 rounded hover:bg-blue-100">
                  🌐 Договор двуезичен (BG+EN)
                </button>
                <button onClick={() => setTemplateForm(f=>({...f, content: GARAGE_TEMPLATE, name: f.name || 'Договор на английски'}))}
                  className="text-xs px-2 py-1 bg-green-50 border border-green-200 text-green-700 rounded hover:bg-green-100">
                  📋 Договор на английски (EN)
                </button>
                <button onClick={() => setTemplateForm(f=>({...f, content: INTERNET_TEMPLATE, name: f.name || 'Договор за интернет', kind: 'интернет'}))}
                  className="text-xs px-2 py-1 bg-blue-50 border border-blue-200 text-blue-700 rounded hover:bg-blue-100">
                  🌐 Договор за интернет
                </button>
              </div>
            </div>
            <textarea
              value={templateForm.content}
              onChange={e => setTemplateForm(f => ({...f, content: e.target.value}))}
              rows={24}
              className="w-full font-mono text-xs border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="Поставете текста на договора тук с {{ПЛЕЙСХОЛДЪРИ}}"
            />
            <div className="flex justify-between mt-3">
              {editingTemplate && (
                <button onClick={() => { setEditingTemplate(null); setTemplateForm({ name: '', content: DEFAULT_TEMPLATE, kind: 'наем' }) }}
                  className="px-4 py-2 text-sm text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg">
                  Отказ
                </button>
              )}
              <button onClick={saveTemplate} disabled={!templateForm.name || !templateForm.content}
                className="ml-auto px-5 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-lg">
                💾 Запази шаблона
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Annex modal */}
      {annexModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg flex flex-col" style={{ maxHeight: '90vh' }}>
            <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between flex-shrink-0">
              <div>
                <h3 className="font-bold text-gray-900">📎 Анекс към договор</h3>
                <p className="text-xs text-gray-500 mt-0.5">Договор № {annexModal.contract_number} — {annexModal.tenant_name}</p>
              </div>
              <button onClick={() => setAnnexModal(null)} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
            </div>
            <div className="px-6 py-4 overflow-y-auto flex-1 space-y-4">
              {/* New annex form */}
              <div className="bg-purple-50 border border-purple-200 rounded-xl p-4 space-y-3">
                <div className="text-sm font-semibold text-purple-800">Нов анекс</div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Дата на анекса</label>
                    <input type="date" value={annexForm.annex_date}
                      onChange={e => setAnnexForm(f => ({ ...f, annex_date: e.target.value }))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Нова крайна дата</label>
                    <input type="date" value={annexForm.new_end_date}
                      onChange={e => setAnnexForm(f => ({ ...f, new_end_date: e.target.value }))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
                    {annexModal.end_date && (
                      <div className="mt-1 text-[11px]">
                        {annexForm.new_end_date === annexModal.end_date
                          ? <span className="text-gray-500">Срокът остава непроменен (само наемът се променя)</span>
                          : <button type="button" onClick={() => setAnnexForm(f => ({ ...f, new_end_date: annexModal.end_date }))}
                              className="text-purple-700 hover:underline">Без промяна на срока (до {fmtDate(annexModal.end_date)})</button>}
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Нова наемна цена</label>
                    <input type="number" value={annexForm.new_monthly_rent} min="0" step="1"
                      onChange={e => setAnnexForm(f => ({ ...f, new_monthly_rent: e.target.value }))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Валута</label>
                    <select value={annexForm.new_currency}
                      onChange={e => setAnnexForm(f => ({ ...f, new_currency: e.target.value }))}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500">
                      <option value="EUR">EUR €</option>
                      <option value="BGN">BGN лв.</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Допълнителни бележки (по избор)</label>
                  <textarea value={annexForm.notes} rows={2}
                    onChange={e => setAnnexForm(f => ({ ...f, notes: e.target.value }))}
                    placeholder="напр. наемателят поема разходите за..."
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
                </div>
                {annexForm.new_monthly_rent && Number(annexForm.new_monthly_rent) !== Number(annexModal.monthly_rent) && (
                  <div className={`text-xs font-medium px-3 py-2 rounded-lg ${Number(annexForm.new_monthly_rent) > Number(annexModal.monthly_rent) ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
                    {Number(annexForm.new_monthly_rent) > Number(annexModal.monthly_rent) ? '▲' : '▼'} Промяна от {Number(annexModal.monthly_rent).toLocaleString('bg-BG')} → {Number(annexForm.new_monthly_rent).toLocaleString('bg-BG')} {annexForm.new_currency}
                  </div>
                )}
                <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={annexSendAfter} onChange={e => setAnnexSendAfter(e.target.checked)} />
                  ✉️ Изпрати на наемателя веднага след генериране{annexModal.tenant_email ? ` (${annexModal.tenant_email})` : ' (няма имейл — добави в договора)'}
                </label>
                <button onClick={createAnnex} disabled={creatingAnnex || !annexForm.annex_date || !annexForm.new_end_date || !annexForm.new_monthly_rent}
                  className="w-full py-2 text-sm font-semibold text-white bg-purple-600 hover:bg-purple-700 disabled:opacity-50 rounded-lg">
                  {creatingAnnex ? 'Генерира...' : '📎 Създай анекс и PDF'}
                </button>
              </div>

              {/* Existing annexes — пълен архив */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-sm font-semibold text-gray-700">Съществуващи анекси {annexes.length > 0 && `(${annexes.length})`}</div>
                  <label className={`text-xs font-medium px-2 py-1 rounded-lg cursor-pointer ${annexUploadBusy ? 'bg-gray-100 text-gray-400' : 'bg-purple-50 text-purple-700 hover:bg-purple-100'}`}>
                    {annexUploadBusy ? 'Качва…' : '📎 Качи стар анекс'}
                    <input type="file" multiple accept=".pdf,.docx,image/*" className="hidden" disabled={annexUploadBusy}
                      onChange={e => { uploadOldAnnex(e.target.files); e.target.value = '' }} />
                  </label>
                </div>
                {annexes.length === 0 ? (
                  <div className="text-xs text-gray-400">Няма анекси. Създай нов горе или качи стар (подписан) — PDF, Word или снимки.</div>
                ) : (
                  <div className="space-y-2">
                    {annexes.map(a => (
                      <div key={a.id} className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                        <div>
                          <div className="text-xs font-bold text-purple-700">{a.annex_number}{(a.notes || '').includes('качен архивен') ? ' 📎' : ''}</div>
                          <div className="text-xs text-gray-500">{fmtDate(a.annex_date)} · до {fmtDate(a.new_end_date)} · {Number(a.new_monthly_rent).toLocaleString('bg-BG')} {a.new_currency}</div>
                        </div>
                        <div className="flex gap-2">
                          <button title="Отвори"
                            onClick={() => apiFetch(`${API}/api/contracts/${annexModal.id}/annexes/${a.id}/pdf`).then(r => r.blob()).then(b => window.open(URL.createObjectURL(b), '_blank'))}
                            className="px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded">📄</button>
                          <button title="Изпрати на наемателя" onClick={() => sendAnnex(a)}
                            className="px-2 py-1 text-xs bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 rounded">✉️</button>
                          <button onClick={() => deleteAnnex(a)}
                            className="px-2 py-1 text-xs bg-red-50 border border-red-200 text-red-600 hover:bg-red-100 rounded">🗑️</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="flex-shrink-0 px-6 py-3 border-t border-gray-200 flex justify-end">
              <button onClick={() => setAnnexModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Затвори</button>
            </div>
          </div>
        </div>
      )}

      {/* Signed copy modal — подписаният хартиен екземпляр стои до договора */}
      {signedModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md flex flex-col" style={{ maxHeight: '90vh' }}>
            <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between flex-shrink-0">
              <div>
                <h3 className="font-bold text-gray-900">✍️ Подписан екземпляр</h3>
                <p className="text-xs text-gray-500 mt-0.5">Договор № {signedModal.contract_number || 'Д' + signedModal.id} — {signedModal.tenant_name}</p>
              </div>
              <button onClick={() => setSignedModal(null)} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
            </div>
            <div className="px-6 py-4 overflow-y-auto flex-1 space-y-4">
              {signedModal.signed_pdf_path ? (
                <div className="bg-green-50 border border-green-200 rounded-xl p-4 space-y-2">
                  <div className="text-sm font-semibold text-green-800">✅ Качен — подписан на {fmtDate(signedModal.signed_at)}</div>
                  <div className="flex gap-2 flex-wrap">
                    <button onClick={() => openFile(`${API}/api/contracts/${signedModal.id}/signed/pdf`)}
                      className="px-3 py-1.5 text-xs font-medium bg-white border border-green-300 text-green-700 hover:bg-green-100 rounded-lg">📄 Отвори</button>
                    {/* Архивен договор: сканът Е договорът — няма какво да се премахва, само замяна */}
                    {signedModal.signed_pdf_path !== signedModal.pdf_path && (signedConfirmRemove ? (
                      <span className="inline-flex items-center gap-1">
                        <button onClick={removeSigned} disabled={signedBusy} className="px-3 py-1.5 text-xs font-medium bg-red-600 text-white rounded-lg disabled:opacity-50">Премахни</button>
                        <button onClick={() => setSignedConfirmRemove(false)} className="px-3 py-1.5 text-xs bg-gray-100 text-gray-700 rounded-lg border">Не</button>
                      </span>
                    ) : (
                      <button onClick={() => setSignedConfirmRemove(true)} disabled={signedBusy}
                        className="px-3 py-1.5 text-xs font-medium bg-white border border-red-200 text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50">🗑 Премахни</button>
                    ))}
                  </div>
                  <div className="text-xs text-green-700/80">
                    {signedModal.signed_pdf_path === signedModal.pdf_path
                      ? 'Това е качен архивен договор — сканът е подписаният екземпляр. Качването на нов файл по-долу го заменя.'
                      : 'Качването на нов файл по-долу заменя този.'}
                  </div>
                </div>
              ) : (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800">
                  ⚠️ Няма качен подписан екземпляр. Генерираният PDF (📄) е неподписаният текст.
                </div>
              )}

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Дата на подписване</label>
                  <input type="date" value={signedDate} onChange={e => setSignedDate(e.target.value)}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500" />
                </div>
                <label className={`block text-center text-sm font-semibold px-4 py-3 rounded-lg cursor-pointer ${signedBusy ? 'bg-gray-100 text-gray-400' : 'bg-green-600 hover:bg-green-700 text-white'}`}>
                  {signedBusy ? 'Качва…' : (signedModal.signed_pdf_path ? '🔁 Замени с нов файл' : '📤 Качи подписания — PDF, Word или снимки')}
                  <input type="file" multiple accept=".pdf,.docx,image/*" className="hidden" disabled={signedBusy}
                    onChange={e => { uploadSigned(e.target.files); e.target.value = '' }} />
                </label>
                <div className="text-xs text-gray-400">Няколко снимки от телефона се събират в един PDF. Наемателят вижда подписания екземпляр в портала си.</div>
              </div>
            </div>
            <div className="flex-shrink-0 px-6 py-3 border-t border-gray-200 flex justify-end">
              <button onClick={() => setSignedModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Затвори</button>
            </div>
          </div>
        </div>
      )}

      {/* Activate modal — какво да се издаде заедно с активирането */}
      {actModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md">
            <div className="px-6 py-4 border-b border-gray-200">
              <h3 className="font-bold text-gray-900">✅ Активиране на договор</h3>
              <p className="text-xs text-gray-500 mt-0.5">№ {actModal.contract_number || 'Д' + actModal.id} — {actModal.tenant_name}{actModal.property_address ? ` · ${actModal.property_address}` : ''}</p>
            </div>
            <div className="px-6 py-4 space-y-3 text-sm">
              <p className="text-gray-600">Активирането обновява портфолиото и създава онлайн профил за наемателя.</p>
              {kindOf(actModal) === 'интернет' ? (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">🌐 Интернет договор — не пипа наема на имота; таксата се фактурира от плащането в портала.</div>
              ) : (
                <>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input type="checkbox" className="mt-0.5" checked={actOpts.issue_invoice} onChange={e => setActOpts(o => ({ ...o, issue_invoice: e.target.checked }))} />
                    <span>
                      <span className="font-medium text-gray-800">🧾 Издай първата наемна фактура</span>
                      <span className="block text-xs text-gray-500">Включва фактурирането за имота; при започване по средата на месеца сумата е про-рата. Изпраща се и към счетоводството.</span>
                    </span>
                  </label>
                  {Number(actModal.deposit) > 0 ? (
                    <div className={`rounded-lg border p-3 ${actOpts.issue_deposit ? 'bg-amber-50 border-amber-200' : 'border-gray-200'}`}>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input type="checkbox" className="mt-0.5" checked={actOpts.issue_deposit} onChange={e => setActOpts(o => ({ ...o, issue_deposit: e.target.checked }))} />
                        <span>
                          <span className="font-medium text-gray-800">🔐 Издай фактура за депозита — {Number(actModal.deposit).toLocaleString('bg-BG')} {actModal.currency || 'EUR'}</span>
                          <span className="block text-xs text-gray-500">Отделна фактура, свързана с този договор. Иначе остава в „Депозит без фактура" във Фактури.</span>
                        </span>
                      </label>
                      {actOpts.issue_deposit && (
                        <label className="flex items-start gap-2 cursor-pointer mt-2 ml-6">
                          <input type="checkbox" className="mt-0.5" checked={actOpts.deposit_with_vat} onChange={e => setActOpts(o => ({ ...o, deposit_with_vat: e.target.checked }))} />
                          <span>
                            <span className="text-gray-800">с 20% ДДС</span>
                            <span className="block text-xs text-gray-500">Депозитът е връщаема гаранция (чл.26 ал.5 ЗДДС) — с ДДС при връщането трябва кредитно известие.</span>
                          </span>
                        </label>
                      )}
                    </div>
                  ) : (
                    <div className="text-xs text-gray-400">Договорът е без депозит.</div>
                  )}
                  {(actOpts.issue_invoice || actOpts.issue_deposit) && (
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input type="checkbox" className="mt-0.5" checked={actOpts.send_email} onChange={e => setActOpts(o => ({ ...o, send_email: e.target.checked }))} />
                      <span>
                        <span className="font-medium text-gray-800">✉️ Изпрати фактурата на наемателя</span>
                        <span className="block text-xs text-gray-500">
                          PDF по имейл{actModal.tenant_email ? ' на ' + actModal.tenant_email : ' (на имейла на имота)'} — същото като бутона ✉️ във Фактури. Без отметка фактурата само се издава и наемателят я вижда в портала.
                        </span>
                      </span>
                    </label>
                  )}
                </>
              )}
            </div>
            <div className="px-6 py-3 border-t border-gray-200 flex justify-end gap-2">
              <button onClick={() => setActModal(null)} disabled={activating} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Отказ</button>
              <button onClick={doActivate} disabled={activating} className="px-4 py-2 text-sm font-semibold text-white bg-green-600 hover:bg-green-700 rounded-lg disabled:opacity-50">
                {activating ? 'Активира…' : '✅ Активирай'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit modal */}
      {editModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg flex flex-col" style={{ maxHeight: '90vh' }}>
            <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between flex-shrink-0">
              <div>
                <h3 className="font-bold text-gray-900">✏️ Редакция на договор</h3>
                <p className="text-xs text-gray-500 mt-0.5">{KIND_LABELS[kindOf(editModal)].one} № {editModal.contract_number || 'Д' + editModal.id}{editModal.property_address ? ` · ${editModal.property_address}` : ''}</p>
              </div>
              <button onClick={() => setEditModal(null)} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
            </div>
            <div className="px-6 py-4 overflow-y-auto flex-1 grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              {editModal.signed_pdf_path !== editModal.pdf_path && (
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-gray-600 mb-1">Бланка</label>
                  <select value={editForm.template_id} onChange={e => setEditForm(f => ({ ...f, template_id: e.target.value }))}
                    className={`w-full border rounded-lg px-3 py-2 ${templates.find(t => String(t.id) === String(editForm.template_id)) && kindOf(templates.find(t => String(t.id) === String(editForm.template_id))) !== kindOf(editModal) ? 'border-blue-400 bg-blue-50' : 'border-gray-300'}`}>
                    {!templates.some(t => String(t.id) === String(editForm.template_id)) && <option value="">— без бланка (архивен) —</option>}
                    {templates.map(t => <option key={t.id} value={t.id}>{KIND_LABELS[kindOf(t)].one === 'Договор за интернет' ? '🌐 ' : '🏠 '}{t.name}</option>)}
                  </select>
                  <div className="text-xs text-gray-400 mt-1">Смяната на бланката генерира PDF-а наново по нея; видът на договора следва бланката (🏠 наем / 🌐 интернет).</div>
                </div>
              )}
              <div className="md:col-span-2 border border-gray-200 rounded-lg p-3">
                <label className="block text-xs font-medium text-gray-600 mb-2">Наемодател — страна по договора</label>
                <div className="flex gap-3 mb-2">
                  {[['физическо','👤 Физическо лице'],['дружество','🏢 Дружество']].map(([val,lbl]) => (
                    <label key={val} className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border cursor-pointer text-sm font-medium ${editForm.landlord_type===val ? 'bg-blue-50 border-blue-500 text-blue-800' : 'bg-white border-gray-300 text-gray-700'}`}>
                      <input type="radio" name="edit_landlord_type" value={val} checked={editForm.landlord_type===val}
                        onChange={e => setEditForm(f => ({
                          ...f,
                          landlord_type: e.target.value,
                          ...(e.target.value === 'дружество'
                            ? { landlord_name: '', landlord_egn: '', landlord_address: '', landlord_lk: '', landlord_lk_date: '' }
                            : {}),
                        }))} className="hidden" />
                      {lbl}
                    </label>
                  ))}
                </div>
                {editForm.landlord_type === 'физическо' ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <input value={editForm.landlord_name} onChange={e => setEditForm(f => ({ ...f, landlord_name: e.target.value }))}
                      placeholder="Трите имена" className="md:col-span-2 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                    <input value={editForm.landlord_egn} onChange={e => setEditForm(f => ({ ...f, landlord_egn: e.target.value }))}
                      placeholder="ЕГН" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                    <input value={editForm.landlord_address} onChange={e => setEditForm(f => ({ ...f, landlord_address: e.target.value }))}
                      placeholder="Адрес по лична карта" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                    <input value={editForm.landlord_lk} onChange={e => setEditForm(f => ({ ...f, landlord_lk: e.target.value }))}
                      placeholder="Номер на ЛК" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                    <input value={editForm.landlord_lk_date} onChange={e => setEditForm(f => ({ ...f, landlord_lk_date: e.target.value }))}
                      placeholder="Издадена на (01.01.2020)" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                    <div className="md:col-span-2 text-xs text-blue-700">💵 Плащане в брой — банковата сметка е на дружеството.</div>
                  </div>
                ) : (
                  <div className="text-xs text-gray-500">Данните идват от <strong>Настройки → Данни на издателя</strong> (име, ЕИК, адрес, МОЛ, IBAN).</div>
                )}
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-gray-600 mb-1">Наемател</label>
                <input value={editForm.tenant_name} onChange={e => setEditForm(f => ({ ...f, tenant_name: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Имейл</label>
                <input value={editForm.tenant_email} onChange={e => setEditForm(f => ({ ...f, tenant_email: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Телефон</label>
                <input value={editForm.tenant_phone} onChange={e => setEditForm(f => ({ ...f, tenant_phone: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">{kindOf(editModal) === 'интернет' ? 'Месечна такса' : 'Наем/мес'}</label>
                <div className="flex gap-2">
                  <input type="number" step="0.01" value={editForm.monthly_rent} onChange={e => setEditForm(f => ({ ...f, monthly_rent: e.target.value }))}
                    className={`w-full border rounded-lg px-3 py-2 ${!(Number(editForm.monthly_rent) > 0) ? 'border-amber-400 bg-amber-50' : 'border-gray-300'}`} />
                  <select value={editForm.currency} onChange={e => setEditForm(f => ({ ...f, currency: e.target.value }))} className="border border-gray-300 rounded-lg px-2">
                    <option>EUR</option><option>BGN</option>
                  </select>
                </div>
                {kindOf(editModal) === 'интернет' && planPriceFor(editModal.property_id) && Number(editForm.monthly_rent) !== planPriceFor(editModal.property_id) && (
                  <button type="button" onClick={() => setEditForm(f => ({ ...f, monthly_rent: planPriceFor(editModal.property_id) }))} className="text-xs text-blue-600 hover:underline mt-1">
                    Планът за имота е {planPriceFor(editModal.property_id)} € — вземи го
                  </button>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Депозит</label>
                <input type="number" step="0.01" min="0" value={editForm.deposit} onChange={e => setEditForm(f => ({ ...f, deposit: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Начало</label>
                <input type="date" value={editForm.start_date} onChange={e => setEditForm(f => ({ ...f, start_date: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Край</label>
                <input type="date" value={editForm.end_date} onChange={e => setEditForm(f => ({ ...f, end_date: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Ден на плащане</label>
                <input type="number" min="1" max="31" value={editForm.payment_day} onChange={e => setEditForm(f => ({ ...f, payment_day: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              {kindOf(editModal) === 'наем' && (
                <div className="md:col-span-2">
                  <DepositSplit form={editForm} setForm={setEditForm} />
                </div>
              )}
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-gray-600 mb-1">{kindOf(editModal) === 'интернет' || (templates.find(t => String(t.id) === String(editForm.template_id)) && kindOf(templates.find(t => String(t.id) === String(editForm.template_id))) === 'интернет') ? 'Абонаментен план ({{УСЛОВИЯ}} в бланката — напр. „Net 300 + TV — 300 Mbps")' : 'Допълнителни условия ({{УСЛОВИЯ}})'}</label>
                <textarea rows={2} value={editForm.conditions} onChange={e => setEditForm(f => ({ ...f, conditions: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-gray-600 mb-1">Бележки</label>
                <textarea rows={2} value={editForm.notes} onChange={e => setEditForm(f => ({ ...f, notes: e.target.value }))} className="w-full border border-gray-300 rounded-lg px-3 py-2" />
              </div>
              <div className="md:col-span-2 text-xs text-gray-500">
                {editModal.signed_pdf_path === editModal.pdf_path
                  ? 'Архивен договор (качен скан) — променят се само данните, сканът остава.'
                  : 'Генерираният PDF (и протоколът) се правят наново с новите данни. Подписаният екземпляр, ако е качен, не се пипа.'}
                {editModal.status === 'active' && kindOf(editModal) === 'наем' && ' Наемът в имота следва договора.'}
              </div>
            </div>
            <div className="flex-shrink-0 px-6 py-3 border-t border-gray-200 flex justify-end gap-2">
              <button onClick={() => setEditModal(null)} disabled={editSaving} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Отказ</button>
              <button onClick={saveEdit} disabled={editSaving} className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg disabled:opacity-50">{editSaving ? 'Запис…' : 'Запази'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Terminate modal */}
      {termModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-6">
            <h3 className="font-bold text-gray-900 mb-3">Прекратяване на договор</h3>
            <p className="text-sm text-gray-600 mb-4">Договор № {termModal.contract_number} с {termModal.tenant_name}</p>
            <label className="block text-xs font-medium text-gray-700 mb-1">Дата на прекратяване</label>
            <input type="date" value={termDate} onChange={e => setTermDate(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mb-4 focus:outline-none focus:ring-2 focus:ring-red-500" />
            {kindOf(termModal) === 'наем' && (
              <label className="flex items-start gap-2 mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg cursor-pointer">
                <input type="checkbox" checked={termRelease} onChange={e => setTermRelease(e.target.checked)}
                  className="mt-0.5 rounded border-gray-300 text-amber-600 focus:ring-amber-500" />
                <span className="text-xs text-amber-900">
                  <b>Освободи имота и пусни обявата</b>
                  <span className="block text-amber-800 mt-0.5">
                    Изчиства наемателя от имота, с което публикуваната обява се връща в каталога.
                    Имот, който не е пускан в каталога, само се освобождава.
                  </span>
                </span>
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button onClick={() => setTermModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 rounded-lg">Отказ</button>
              <button onClick={terminateContract} className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg">Прекрати</button>
            </div>
          </div>
        </div>
      )}

      {reinstateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-6">
            <h3 className="font-bold text-gray-900 mb-3">Възстановяване на договор</h3>
            <p className="text-sm text-gray-600 mb-4">Договор № {reinstateModal.contract_number || '#' + reinstateModal.id} с {reinstateModal.tenant_name}</p>
            <label className="block text-xs font-medium text-gray-700 mb-1">Краен срок на договора</label>
            <input type="date" value={reinstateDate} onChange={e => setReinstateDate(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm mb-2 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
            <p className="text-[11px] text-gray-500 mb-4">Прекратяването е записало тук деня, в който е спрян договорът. Върни истинския краен срок или остави празно за безсрочен.</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setReinstateModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 rounded-lg">Отказ</button>
              <button onClick={reinstate} className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg">Възстанови</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
