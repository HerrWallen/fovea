import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOrConvertKanbanBoard, login, restoreTrashFile, saveFile } from '../../web/src/api';
import { filterQuickCommands } from '../../web/src/lib/quick-commands';
import { setActiveLanguage, translateError } from '../../web/src/i18n/translations';

afterEach(() => {
  setActiveLanguage('en');
  vi.unstubAllGlobals();
});

describe('client language and API errors', () => {
  it.each(['en', 'sv'] as const)('sends %s when creating a board or restoring a file', async (language) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    setActiveLanguage(language);

    await createOrConvertKanbanBoard('Notes', true);
    await restoreTrashFile('Notes/draft.md');

    expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/api/board', { path: 'Notes', createFolder: true, language }],
      ['/api/trash/restore', { trashPath: 'Notes/draft.md', language }],
    ]);
  });

  it.each([
    ['en', 'Incorrect username or password.', 'Something went wrong. Please try again.'],
    ['sv', 'Fel användarnamn eller lösenord.', 'Något gick fel. Försök igen.'],
  ] as const)('localizes coded errors in %s without exposing server messages', async (language, credentials, generic) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      errorCode: 'invalid_credentials',
      message: 'Backend diagnostic',
    }, { status: 401 })));
    setActiveLanguage(language);

    const error = await login('example', 'incorrect').catch((err: unknown) => err);
    expect(error).toMatchObject({ status: 401, code: 'invalid_credentials' });
    expect(translateError(error)).toBe(credentials);
    expect(translateError({ errorCode: 'unknown' }, 'Operation-specific fallback')).toBe(generic);
  });

  it('passes through the ETag and status needed by the comparison view', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      errorCode: 'conflict',
      currentEtag: '"disk-version"',
    }, { status: 409 })));

    await expect(saveFile('draft.md', 'Unsaved text', '"original-version"')).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
      currentEtag: '"disk-version"',
    });
  });

  it('updates quick command labels without rebuilding the command menu state', () => {
    expect(filterQuickCommands('code')[0]?.label).toBe('Code block');
    setActiveLanguage('sv');
    expect(filterQuickCommands('kod')[0]?.label).toBe('Kodblock');
    setActiveLanguage('en');
    expect(filterQuickCommands('code')[0]?.label).toBe('Code block');
  });
});
