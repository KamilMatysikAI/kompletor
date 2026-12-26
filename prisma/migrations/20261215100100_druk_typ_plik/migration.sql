-- typ zlecenia druku `plik`: plik PDF przypięty do produktu (ProductPrintFile). Osobna migracja: nowa wartość typu
-- nie może być użyta w tej samej transakcji, w której ją dodano.
ALTER TYPE "PrintJobType" ADD VALUE 'plik';
