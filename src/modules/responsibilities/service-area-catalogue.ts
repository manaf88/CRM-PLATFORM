/**
 * The service areas an agency works in — the rows of the responsibility
 * matrix, and the list the area-name dropdown is built from.
 *
 * Each key matches the task type of the same name, which is how a task finds
 * the people who approve or supervise it.
 */
export enum ServiceAreaKey {
  PLAN = 'PLAN',
  DESIGN = 'DESIGN',
  CAPTIONS = 'CAPTIONS',
  REELS = 'REELS',
  PHOTO_SHOOT = 'PHOTO_SHOOT',
  IT = 'IT',
  OPERATIONS = 'OPERATIONS',
  PR = 'PR',
}

/** The dropdown's escape hatch: an area with a name the list does not have. */
export const CUSTOM_SERVICE_AREA = 'OTHER';

export type ServiceAreaOption = ServiceAreaKey | typeof CUSTOM_SERVICE_AREA;

export type ServiceAreaDefinition = {
  key: ServiceAreaKey;
  name: string;
  nameAr: string;
  /**
   * Other spellings an area may already carry from before the dropdown, in
   * either language. Used only to find old areas that were never given a key.
   * Compared lower-cased and trimmed.
   */
  aliases: string[];
};

export const SERVICE_AREA_CATALOGUE: ServiceAreaDefinition[] = [
  {
    key: ServiceAreaKey.PLAN,
    name: 'Plan',
    nameAr: 'الخطة',
    aliases: [
      'plan',
      'planning',
      'content plan',
      'خطة',
      'الخطة',
      'خطة المحتوى',
      'التخطيط',
    ],
  },
  {
    key: ServiceAreaKey.DESIGN,
    name: 'Design',
    nameAr: 'التصميم',
    aliases: ['design', 'creative', 'تصميم', 'التصميم'],
  },
  {
    key: ServiceAreaKey.CAPTIONS,
    name: 'Captions',
    nameAr: 'الكابشن',
    aliases: [
      'captions',
      'caption',
      'copywriting',
      'copy',
      'content',
      'كابشن',
      'الكابشن',
      'كتابة',
      'كتابة المحتوى',
      'المحتوى',
    ],
  },
  {
    key: ServiceAreaKey.REELS,
    name: 'Reels',
    nameAr: 'الريلز',
    aliases: ['reels', 'reel', 'video', 'ريلز', 'الريلز', 'فيديو'],
  },
  {
    key: ServiceAreaKey.PHOTO_SHOOT,
    name: 'Photo Shoot',
    nameAr: 'التصوير',
    aliases: [
      'photo shoot',
      'photoshoot',
      'photography',
      'shoot',
      'تصوير',
      'التصوير',
    ],
  },
  {
    key: ServiceAreaKey.IT,
    name: 'IT',
    nameAr: 'تقنية المعلومات',
    aliases: ['it', 'tech', 'technology', 'تقنية', 'تقنية المعلومات', 'آي تي'],
  },
  {
    key: ServiceAreaKey.OPERATIONS,
    name: 'Operations',
    nameAr: 'العمليات',
    aliases: ['operations', 'ops', 'عمليات', 'العمليات'],
  },
  {
    key: ServiceAreaKey.PR,
    name: 'PR',
    nameAr: 'العلاقات العامة',
    aliases: ['pr', 'public relations', 'علاقات عامة', 'العلاقات العامة'],
  },
];

export function findServiceArea(
  key: string | null | undefined,
): ServiceAreaDefinition | undefined {
  return SERVICE_AREA_CATALOGUE.find((area) => area.key === key);
}
