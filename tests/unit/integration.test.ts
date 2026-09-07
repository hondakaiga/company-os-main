import { describe, expect, it } from 'vitest'

import {
  checkDriveReadiness,
  checkSheetsReadiness,
  describeReadiness,
  extractDriveFolderId,
  extractSpreadsheetId,
  INTEGRATION_PROVIDERS,
  isIntegrationProvider,
  parseIntegrationConfig,
} from '@/modules/integrations/domain/integration'

describe('parseIntegrationConfig: 壊れた設定でも例外にしない', () => {
  it('空の設定を既定値で埋める', () => {
    expect(parseIntegrationConfig('google_drive', {})).toEqual({ root_folder_id: null })
    expect(parseIntegrationConfig('google_sheets', {})).toEqual({
      spreadsheet_id: null,
      sheet_name: '経費',
    })
  })

  it('null や不正な型でも既定値に落とす', () => {
    // 連携設定が壊れているだけで画面全体が落ちてはならない
    expect(parseIntegrationConfig('google_drive', null)).toEqual({ root_folder_id: null })
    expect(parseIntegrationConfig('google_drive', 'こわれている')).toEqual({
      root_folder_id: null,
    })
    expect(parseIntegrationConfig('google_sheets', { spreadsheet_id: 42 })).toEqual({
      spreadsheet_id: null,
      sheet_name: '経費',
    })
  })

  it('正しい設定はそのまま通す', () => {
    expect(parseIntegrationConfig('google_sheets', { spreadsheet_id: 'abc', sheet_name: '一覧' }))
      .toEqual({ spreadsheet_id: 'abc', sheet_name: '一覧' })
  })
})

describe('readiness: 既定は OFF、OFF でも業務は動く', () => {
  it('OFF なら理由は disabled', () => {
    const result = checkDriveReadiness({
      isEnabled: false,
      hasCredentials: true,
      config: { root_folder_id: 'folder' },
    })

    expect(result).toEqual({ ready: false, reason: 'disabled' })
  })

  it('鍵が無ければ ON にしても使えない', () => {
    const result = checkDriveReadiness({
      isEnabled: true,
      hasCredentials: false,
      config: { root_folder_id: 'folder' },
    })

    expect(result).toEqual({ ready: false, reason: 'missing_credentials' })
  })

  it('フォルダ未設定なら使えない', () => {
    const result = checkDriveReadiness({
      isEnabled: true,
      hasCredentials: true,
      config: { root_folder_id: null },
    })

    expect(result).toEqual({ ready: false, reason: 'missing_root_folder' })
  })

  it('すべて揃えば使える', () => {
    expect(
      checkDriveReadiness({
        isEnabled: true,
        hasCredentials: true,
        config: { root_folder_id: 'folder' },
      }),
    ).toEqual({ ready: true })

    expect(
      checkSheetsReadiness({
        isEnabled: true,
        hasCredentials: true,
        config: { spreadsheet_id: 'sheet', sheet_name: '経費' },
      }),
    ).toEqual({ ready: true })
  })

  it('シート ID が無ければ使えない', () => {
    expect(
      checkSheetsReadiness({
        isEnabled: true,
        hasCredentials: true,
        config: { spreadsheet_id: null, sheet_name: '経費' },
      }),
    ).toEqual({ ready: false, reason: 'missing_spreadsheet' })
  })

  it('すべての理由に、次に何をすればよいかの説明がある', () => {
    for (const reason of [
      'disabled',
      'missing_credentials',
      'missing_root_folder',
      'missing_spreadsheet',
    ] as const) {
      expect(describeReadiness(reason).length).toBeGreaterThan(5)
    }
  })
})

describe('extractSpreadsheetId: URL を貼っても ID を取れる', () => {
  it('スプレッドシートの URL から取り出す', () => {
    expect(
      extractSpreadsheetId('https://docs.google.com/spreadsheets/d/1AbC-dEf_123/edit#gid=0'),
    ).toBe('1AbC-dEf_123')
  })

  it('素の ID をそのまま受け取る', () => {
    expect(extractSpreadsheetId('1AbC-dEf_1234567')).toBe('1AbC-dEf_1234567')
  })

  it('空文字と短すぎる文字列は null', () => {
    expect(extractSpreadsheetId('')).toBeNull()
    expect(extractSpreadsheetId('   ')).toBeNull()
    expect(extractSpreadsheetId('abc')).toBeNull()
  })

  it('関係のない URL は null', () => {
    expect(extractSpreadsheetId('https://example.com/hello')).toBeNull()
  })
})

describe('extractDriveFolderId', () => {
  it('フォルダの URL から取り出す', () => {
    expect(extractDriveFolderId('https://drive.google.com/drive/folders/0AXyz-9_ABC?usp=sharing'))
      .toBe('0AXyz-9_ABC')
  })

  it('素の ID をそのまま受け取る', () => {
    expect(extractDriveFolderId('0AXyz-9_ABCdef')).toBe('0AXyz-9_ABCdef')
  })

  it('読み取れないものは null', () => {
    expect(extractDriveFolderId('マイドライブ')).toBeNull()
    expect(extractDriveFolderId('')).toBeNull()
  })
})

describe('isIntegrationProvider', () => {
  it('既知の連携だけを受け入れる', () => {
    for (const provider of INTEGRATION_PROVIDERS) {
      expect(isIntegrationProvider(provider)).toBe(true)
    }
    expect(isIntegrationProvider('dropbox')).toBe(false)
    expect(isIntegrationProvider(null)).toBe(false)
  })
})
