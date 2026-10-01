import 'server-only'

import { describeBankAccount } from '@/modules/bank-accounts/domain/bank-account'
import { listBankAccounts } from '@/modules/bank-accounts/repository'
import { listPartners, listPaymentTerms } from '@/modules/partners/repository'
import { listPaymentTermRules } from '@/modules/invoices/repository'

import type { BankAccountOption, NewPartnerChoices, PartnerOption } from './invoice-form'

/**
 * フォームで選べる請求先（請求先になりうる取引先のみ）と、その支払サイト。
 *
 * 並びは GAS 版と同じく「最近請求書を作った順」。一度も使っていない取引先は名前順で後ろに並ぶ。
 */
export async function loadPartnerOptions(organizationId: string): Promise<PartnerOption[]> {
  const [partners, terms] = await Promise.all([
    listPartners(organizationId),
    listPaymentTermRules(organizationId),
  ])

  return partners
    .filter((partner) => partner.isCustomer)
    .sort((a, b) => {
      const ta = a.lastUsedAt === null ? 0 : Date.parse(a.lastUsedAt)
      const tb = b.lastUsedAt === null ? 0 : Date.parse(b.lastUsedAt)
      return tb - ta || a.name.localeCompare(b.name, 'ja')
    })
    .map((partner) => {
      const term = terms.find((item) => item.id === partner.paymentTermId)
      return {
        id: partner.id,
        name: partner.name,
        email: partner.email,
        ccEmails: partner.ccEmails,
        paymentTermLabel: term?.label ?? null,
        paymentTermRule: term?.rule ?? null,
      }
    })
}

/** 「＋ 新規取引先」で選べる区分と支払サイト（どちらも会社ごとの設定・マスタから取る）。 */
export async function loadNewPartnerChoices(
  organizationId: string,
  fileCategories: Record<string, string>,
): Promise<NewPartnerChoices> {
  const [terms, rules] = await Promise.all([listPaymentTerms(organizationId), listPaymentTermRules(organizationId)])

  return {
    categories: Object.keys(fileCategories),
    paymentTerms: terms
      .filter((term) => term.isActive)
      .map((term) => ({
        id: term.id,
        label: term.label,
        rule: rules.find((rule) => rule.id === term.id)?.rule ?? null,
      })),
  }
}

export function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/** 請求書ごとに選べる振込先（既定が先頭に来る）。 */
export async function loadBankAccountOptions(organizationId: string): Promise<BankAccountOption[]> {
  const accounts = await listBankAccounts(organizationId)

  return accounts.map((account) => ({
    id: account.id,
    label: account.label,
    description: describeBankAccount(account),
    accountHolder: account.accountHolder,
    isDefault: account.isDefault,
  }))
}
