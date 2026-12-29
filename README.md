# Primal Engine

Calcolatore del ritmo circadiano e del sonno per turnisti.  
Applicazione web single-page (HTML + CSS + JavaScript Vanilla), senza dipendenze esterne.

## Funzionalità

- Calcolo preciso degli orari di sonno basato su cicli da 90 minuti
- Distinzione chiara tra:
  - **Fine Luce Blu**
  - **Inizio Routine**
  - **Ora di Letto** (lights-out)
  - **Addormentamento Effettivo**
- Latenza adattiva con integratori dinamici (Inositolo, Magnesio, Glicina, Melatonina)
- Supporto vincoli di turno (`PRE_SHIFT` / `POST_SHIFT`)
- Warning in tempo reale se si supera l’orario ideale di inizio routine
- Interfaccia dark mode, responsive e ottimizzata per mobile
- Funziona completamente offline

## Come usarlo

1. Scarica o clona il repository.
2. Apri il file `index.html` in qualsiasi browser moderno.
3. Imposta i parametri e visualizza il piano calcolato.

### Pubblicazione su GitHub Pages

1. Carica i file nella root del repository.
2. Vai in **Settings → Pages**.
3. Seleziona il branch `main` e la cartella `/ (root)`.
4. Il sito sarà disponibile all’indirizzo  
   `https://<username>.github.io/<repo>/`

## Logica di calcolo

```
Latenza totale = Latenza base − riduzione integratori (minimo 0)

Addormentamento Effettivo = Sveglia − (Cicli × 90) − Latenza totale
Ora di Letto          = Addormentamento Effettivo − Latenza totale
Inizio Routine        = Ora di Letto − 15 minuti
Fine Luce Blu         = Inizio Routine − 30 minuti
```

## Note

Strumento informativo. Non sostituisce il parere di un medico.  
Se hai sonno, non guidare.

## Licenza

MIT © DM031009
