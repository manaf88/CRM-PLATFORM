import { PartialType } from '@nestjs/mapped-types';

import { CreateContentPostDto } from './create-content-post.dto';

/**
 * Editing a post's content. Its status is deliberately not here: every move
 * — to the client, approved, changes requested, published — goes through the
 * approval endpoints, which log it, notify and check the internal stages. A
 * `status` in this body is refused (400), so nothing reaches APPROVED or
 * PUBLISHED without the client's yes (BE-02).
 */
export class UpdateContentPostDto extends PartialType(CreateContentPostDto) {}
