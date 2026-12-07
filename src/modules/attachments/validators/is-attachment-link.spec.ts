import { ValidationPipe } from '@nestjs/common';

import { CreateCampaignDto } from '../../campaigns/dto/create-campaign.dto';
import { CreateContentPostDto } from '../../content/dto/create-content-post.dto';
import { CreateLeadDto } from '../../leads/dto/create-lead.dto';
import { CreateTaskDto } from '../../tasks/dto/create-task.dto';
import { CreateAttachmentDto } from '../dto/create-attachment.dto';
import { isAttachmentLink, isNetworkPath } from './is-attachment-link';

/**
 * Attachment links: web addresses as before, and now the locations of files
 * on the team's shared drives — nothing else.
 */
describe('attachment links', () => {
  const ACCEPTED = [
    'https://example.com/file',
    'http://example.com/file',
    'https://drive.google.com/drive/folders/1AbC?usp=sharing',
    'Z:\\01 - New Server\\Kirby\\Moe\\Dec R',
    'z:/projects/brief.pdf',
    '\\\\server\\shared\\folder\\file.pdf',
    '\\\\server\\shared',
    'Z:\\عملاء\\تصميم\\شعار.png',
    '\\\\serveur\\partagé\\été 2026\\café.pdf',
    '  Z:\\padded\\path  ',
  ];

  const REFUSED = [
    'javascript:alert(1)',
    'data:text/html,x',
    'vbscript:msgbox(1)',
    'file:///C:/x',
    'ftp://x.com',
    'mailto:a@b.com',
    'example.com/x',
    'just words',
    '',
    '   ',
    'Z:\\bad|name',
    'Z:\\what?',
    'Z:\\a<b',
    'Z:\\a"b',
    'Z:\\a*b',
    'Z:\\a\u0007b',
    'Z:\\nested:colon',
    'Z:',
    'Z:relative',
    '\\\\server',
    '\\\\server\\',
    '\\\\.\\pipe\\x',
    '\\\\?\\C:\\x',
    '//server/share',
    '\\server\\share',
  ];

  describe('telling a network path from a web address', () => {
    it.each([
      ['Z:\\01 - New Server\\Kirby', true],
      ['z:/projects/brief.pdf', true],
      ['\\\\server\\shared\\file.pdf', true],
      ['  \\\\server\\shared  ', true],
      ['https://drive.google.com/x', false],
      ['http://example.com/Z:\\x', false],
      ['', false],
    ])('%j → %s', (value, expected) => {
      expect(isNetworkPath(value)).toBe(expected);
    });
  });

  describe('the rule', () => {
    it.each(ACCEPTED)('accepts %j', (value) => {
      expect(isAttachmentLink(value)).toBe(true);
    });

    it.each(REFUSED)('refuses %j', (value) => {
      expect(isAttachmentLink(value)).toBe(false);
    });

    it('refuses anything that is not a string', () => {
      for (const value of [null, undefined, 42, {}, ['Z:\\x']]) {
        expect(isAttachmentLink(value)).toBe(false);
      }
    });
  });

  /** The same pipe options the app runs with. */
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const validate = (metatype: new () => object, value: object) =>
    pipe.transform(value, { type: 'body', metatype });

  describe('POST …/attachments', () => {
    it('lets a path through untouched', async () => {
      const url = 'Z:\\01 - New Server\\Kirby\\Moe\\Dec R';

      await expect(validate(CreateAttachmentDto, { url })).resolves.toEqual({
        url,
      });
    });

    it('refuses an unsafe scheme with a readable message', async () => {
      await expect(
        validate(CreateAttachmentDto, { url: 'javascript:alert(1)' }),
      ).rejects.toMatchObject({
        response: {
          message: [
            'url must be a full http(s) address or a Windows file path',
          ],
        },
      });
    });

    it('keeps the 2,048-character limit for paths', async () => {
      const head = 'Z:\\';
      const ok = head + 'a'.repeat(2048 - head.length);

      await expect(
        validate(CreateAttachmentDto, { url: ok }),
      ).resolves.toBeDefined();
      await expect(
        validate(CreateAttachmentDto, { url: ok + 'a' }),
      ).rejects.toBeDefined();
    });
  });

  describe('attachmentLinks on create', () => {
    const PATH = '\\\\server\\shared\\folder\\file.pdf';

    it.each([
      ['a task', CreateTaskDto, { title: 'Brief' }],
      [
        'a post',
        CreateContentPostDto,
        { title: 'Reel', contentType: 'REEL', platform: 'INSTAGRAM' },
      ],
      ['a campaign', CreateCampaignDto, { name: 'Ramadan' }],
      ['a lead', CreateLeadDto, { name: 'Sara' }],
    ] as const)(
      'accepts a path on %s, and refuses an unsafe scheme',
      async (_name, metatype, base) => {
        const accepted = (await validate(metatype, {
          ...base,
          attachmentLinks: [{ url: PATH }],
        })) as { attachmentLinks: { url: string }[] };

        expect(accepted.attachmentLinks[0].url).toBe(PATH);

        await expect(
          validate(metatype, {
            ...base,
            attachmentLinks: [{ url: 'data:text/html,x' }],
          }),
        ).rejects.toBeDefined();
      },
    );
  });
});
