# Production staging rehearsal trigger

This marker intentionally triggers the manually authorised, isolated production backup-and-restore acceptance rehearsal. It contains no credentials or backup data.

Restore ordering fix verified by automated regression test; authorised rehearsal rerun.

Second restore-order fix: detach both migration-created stock-dispatch foreign keys around snapshot restore; rerun authorised rehearsal.

Rerun the authorized isolated production snapshot rehearsal after detaching and restoring the stock-dispatch invoice FK.

Rerun the authorized isolated production snapshot rehearsal after detaching and restoring the stock-dispatch invoice-item FK.

Fifth restore-order fix: detach and recreate the stock-dispatch inventory-movement FK around pg_restore; rerun the authorized isolated production snapshot rehearsal.
Sixth restore-order fix: detach and recreate the compatibility migration's customer-adjustment credit-note FK around pg_restore; rerun the authorized isolated production snapshot rehearsal.

Seventh restore-order fix: detach and recreate both stock-dispatch business_id foreign keys around pg_restore; rerun the authorized isolated production snapshot rehearsal.

Eighth restore-order fix: remove migration-created dependent views before pg_restore and recreate them through the compatibility migration; rerun the authorized isolated rehearsal.

Ninth restore-order fix: remove the cash-bank account balances view before replacing cash_bank_movements; rerun the authorised isolated rehearsal.
