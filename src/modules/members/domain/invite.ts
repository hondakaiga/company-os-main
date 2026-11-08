/**
 * メンバー招待の検証（純粋関数）。
 *
 * 【ここで守ること】
 *   「誰を入れるか」と「誰を締め出すか」の判定。
 *   特に、最後の owner を失って組織が管理不能になることを防ぐ。
 */

import { isStandardRole, type MemberRole } from '@/modules/auth/domain/roles'

/** メールアドレスとして最低限の形か。厳密な検証はしない（実在確認はできないため）。 */
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export interface InviteInput {
  email: string
  displayName: string | null
  role: string
}

export interface Invite {
  email: string
  displayName: string | null
  role: MemberRole
}

export type InviteValidation =
  | { ok: true; invite: Invite }
  | { ok: false; field: 'email' | 'role'; message: string }

/**
 * @param existingEmails 登録済みのメンバー（停止中を含む）のメールアドレス
 * @param stoppedEmails そのうち停止中のもの。同じ人を招待し直そうとしたときに、再開の場所を案内する
 */
export function validateInvite(
  input: InviteInput,
  existingEmails: readonly string[],
  stoppedEmails: readonly string[] = [],
): InviteValidation {
  const email = input.email.trim().toLowerCase()

  if (email === '') {
    return { ok: false, field: 'email', message: 'メールアドレスを入力してください。' }
  }

  if (!EMAIL_PATTERN.test(email)) {
    return { ok: false, field: 'email', message: 'メールアドレスの形式が正しくありません。' }
  }

  const sameEmail = (existing: string): boolean => existing.trim().toLowerCase() === email

  // 停止中の人は新しく招待できない（過去の記録とつながった同じメンバーを使い続けるため）
  if (stoppedEmails.some(sameEmail)) {
    return {
      ok: false,
      field: 'email',
      message:
        'このメールアドレスは停止中のメンバーとして登録されています。' +
        '「停止中」のタブから「再開する」を押すと、また使えるようになります。',
    }
  }

  if (existingEmails.some(sameEmail)) {
    return {
      ok: false,
      field: 'email',
      message: 'このメールアドレスは既に登録されています。ロールを変更する場合は一覧から操作してください。',
    }
  }

  // 標準のロールはメンバーとオーナーだけ（045・ADR 0031）
  if (!isStandardRole(input.role)) {
    return { ok: false, field: 'role', message: 'ロールは「メンバー」か「オーナー」を選んでください。' }
  }

  const displayName = input.displayName?.trim()

  return {
    ok: true,
    invite: {
      email,
      displayName: displayName === undefined || displayName === '' ? null : displayName,
      role: input.role,
    },
  }
}

/** 一覧に出すための、判定に必要な情報だけを持つメンバー。 */
export interface MemberSummary {
  id: string
  role: MemberRole
  isActive: boolean
}

export type MemberChangeValidation = { ok: true } | { ok: false; message: string }

/**
 * ロール変更が許されるか。
 *
 * 【最後の owner を降格させない】
 *   owner が 0 人になると、組織設定もメンバー管理もできなくなり復旧できない。
 *   DB からの手作業が必要になるため、アプリ側で止める。
 */
export function validateRoleChange(
  members: readonly MemberSummary[],
  targetId: string,
  newRole: MemberRole,
): MemberChangeValidation {
  const target = members.find((member) => member.id === targetId)
  if (!target) return { ok: false, message: '対象のメンバーが見つかりません。' }

  if (target.role === 'owner' && newRole !== 'owner' && countActiveOwners(members) <= 1) {
    return {
      ok: false,
      message:
        '最後のオーナーを降格できません。先に別のメンバーをオーナーにしてください。オーナーが 0 人になると組織設定を変更できなくなります。',
    }
  }

  return { ok: true }
}

/**
 * 無効化（アカウント停止）が許されるか。
 * ロール変更と同じ理由で、最後の owner は止められない。
 */
export function validateDeactivation(
  members: readonly MemberSummary[],
  targetId: string,
): MemberChangeValidation {
  const target = members.find((member) => member.id === targetId)
  if (!target) return { ok: false, message: '対象のメンバーが見つかりません。' }

  if (!target.isActive) return { ok: false, message: 'このメンバーは既に停止されています。' }

  if (target.role === 'owner' && countActiveOwners(members) <= 1) {
    return {
      ok: false,
      message:
        '最後のオーナーを停止できません。先に別のメンバーをオーナーにしてください。',
    }
  }

  return { ok: true }
}

function countActiveOwners(members: readonly MemberSummary[]): number {
  return members.filter((member) => member.role === 'owner' && member.isActive).length
}

/**
 * 招待のメール（2026-11-01）。
 *
 * 以前は登録しても本人に何も届かず、管理者がアプリのアドレスとログインのしかたを
 * 別に伝える必要があった。登録と同時に、はじめ方を書いたメールを本人へ送る。
 * LINE を使う会社では、友だち追加のリンクと、LINE の中でログインすれば通知までつながることも書く。
 *
 * @param lineFriendUrl 公式アカウントの友だち追加の URL（LINE を使わない会社は null）
 * @param lineOneTap    リッチメニューから開いてログインすれば、その場で LINE がつながる会社か（LINE ログインのチャネルがある）
 */
export function inviteMail(input: {
  organizationName: string
  displayName: string | null
  email: string
  appUrl: string
  lineFriendUrl: string | null
  lineOneTap: boolean
}): { subject: string; text: string } {
  const greeting = input.displayName === null ? '' : `${input.displayName} さん\n\n`
  const line =
    input.lineFriendUrl === null
      ? ''
      : '■ LINE でも使えます\n' +
        '次のリンクから会社の公式アカウントを友だち追加してください。私用の LINE で構いません。\n' +
        `    ${input.lineFriendUrl}\n` +
        (input.lineOneTap
          ? 'トーク画面の下のメニューを押し、上と同じメールアドレスで 1 回ログインすると、LINE に通知が届くようになります。' +
            '次からはメニューを押すだけで開けます。\n\n'
          : 'ログインした後、アプリの「設定」→「LINE 連携」でつなぐと、LINE に通知が届くようになります。\n\n')
  return {
    subject: `${input.organizationName} の業務アプリ（Rakumy）に登録されました`,
    text:
      greeting +
      `${input.organizationName} の業務アプリ「Rakumy」に登録されました。\n` +
      '経費の申請などを、スマホやパソコンから行えます。\n\n' +
      '■ はじめ方（1 回だけ）\n' +
      '1. 次のアドレスを開きます（スマホではホーム画面に追加しておくと便利です）\n' +
      `    ${input.appUrl}/login\n` +
      `2. このメールアドレス（${input.email}）を入れて「メールにコードを送る」を押します\n` +
      '3. 届いた 6 桁のコードを入れると、ログインできます\n\n' +
      line +
      '心当たりがない場合は、このメールを破棄してください（コードを入れない限り、誰もログインできません）。\n\n' +
      `― ${input.organizationName} の Rakumy から自動で送っています。\n`,
  }
}
