import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

/**
 * A country operation that keeps its own cash — Syria, USA, UAE. Never
 * deleted: past records keep pointing at it after it is deactivated.
 */
@Entity('financial_units')
@Index('UQ_financial_units_code', ['code'], { unique: true })
export class FinancialUnit {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Short stable code, e.g. SY, US, AE. Never changes once created. */
  @Column({ type: 'varchar', length: 20 })
  code!: string;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  /** IANA zone for this unit's local dates, if it differs from the agency's. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  timezone!: string | null;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
