import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

/**
 * A currency the agency handles. The list is data, not code: currencies are
 * added and switched off here, and anything not in it is refused.
 */
@Entity('currencies')
@Check('CHK_currencies_scale', `"decimal_scale" BETWEEN 0 AND 6`)
export class Currency {
  /** ISO 4217 code (USD, AED, SYP) or an agreed internal code. */
  @PrimaryColumn({ type: 'varchar', length: 10 })
  code!: string;

  @Column({ type: 'varchar', length: 80 })
  name!: string;

  /**
   * Digits after the decimal point that amounts in this currency may carry.
   * Fixed once a cashbox uses the currency, so old amounts keep their meaning.
   */
  @Column({ name: 'decimal_scale', type: 'smallint' })
  decimalScale!: number;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
