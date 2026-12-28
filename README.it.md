<div align="center">

![trailhead](assets/social-preview.png)

🇬🇧 [English](README.md) · 🇮🇹 **Italiano**

[![website](https://img.shields.io/badge/website-trailhead.marcomigozzi.it-3C7A5A?style=flat-square)](https://trailhead.marcomigozzi.it) [![npm](https://img.shields.io/npm/v/@marcomigozzi/trailhead?style=flat-square&label=npm&color=CB3837)](https://www.npmjs.com/package/@marcomigozzi/trailhead) [![license](https://img.shields.io/github/license/ToRvaLDz/trailhead?style=flat-square&color=3C7A5A)](LICENSE) ![hosts](https://img.shields.io/badge/hosts-Claude%20Code%20%C2%B7%20Codex-1E2A54?style=flat-square) ![commands](https://img.shields.io/badge/commands-26%20verbs-0e8a16?style=flat-square) ![guardrails](https://img.shields.io/badge/guardrails-12%20hooks-e8710a?style=flat-square)

### Il tuo coding agent è bravissimo su un ticket.<br>trailhead gli dà l'intero progetto.

**Avvia e conduci grandi progetti come una mappa di ticket su GitHub Issues,<br>risolvendone uno alla volta finché la via verso la destinazione non è chiara.**

[**Documentazione**](https://trailhead.marcomigozzi.it/docs/) · [Primi passi](https://trailhead.marcomigozzi.it/docs/getting-started) · [Comandi](https://trailhead.marcomigozzi.it/docs/commands) · [Changelog](CHANGELOG.md)

<br>

<img src="assets/readme/journey.svg" width="100%" alt="Da un'idea nebbiosa, attraverso una mappa di ticket su GitHub Issues, fino a un'app funzionante">

</div>

<br>

## 🧭 Il problema che risolve

Un progetto vero non sta in una sessione di un agente. Chiedi «tutta l'app» e ottieni un'ipotesi detta con sicurezza; la spezzi tu e diventi il project manager, la memoria e la colla.

<table>
<tr><th>😵 Senza trailhead → 🗺️ Con trailhead</th></tr>
<tr><td>😵 L'agente <b>indovina</b> le decisioni importanti e te ne accorgi tre file dopo.<br>🗺️ Le decisioni sono <b>ticket</b>: le opzioni sul tavolo, poi un grilling, una domanda alla volta, finché scegli <b>tu</b>.</td></tr>
<tr><td>😵 Il piano vive in una chat che <b>finisce</b>, o in note locali che nessun altro vede.<br>🗺️ Il piano vive su <b>GitHub Issues</b>: la mappa, la discussione, il piano e la verifica, visibili a tutto il team.</td></tr>
<tr><td>😵 Ogni sessione riparte da <b>zero</b>: cosa si è deciso, cosa manca, cosa viene dopo?<br>🗺️ La <b>frontier</b> dice cosa si può prendere adesso; <code>/trailhead:work</code> lo prende con tutto il contesto.</td></tr>
<tr><td>😵 Due agenti nello stesso checkout si <b>sovrascrivono</b> a vicenda.<br>🗺️ Assegnarsi un ticket lo <b>prenota</b>, e ogni sessione concorrente ha il suo worktree o clone.</td></tr>
<tr><td>😵 «Fatto» vuol dire «<b>compila</b>».<br>🗺️ Fatto vuol dire <b>verificato</b>: test, review avversariale e accettazione prima che il ticket si chiuda.</td></tr>
</table>

<br>

## ✨ Cosa ottieni

- **🗺️ Una mappa, non una lista.** Un'idea grande diventa una issue mappa con un ticket figlio per ogni decisione, domanda di ricerca e pezzo di lavoro. Ciò che non sai ancora formulare aspetta nella **fog** finché le risposte precedenti non la diradano. Ogni mappa ha un ordine di lavoro che cambi dicendolo, per esempio *metti #450 prima di #412*.
- **⚙️ Il motore giusto per ogni ticket.** Una **decisione** si sceglie con un grilling, una **ricerca** raccoglie un fatto, una **build** si pianifica e si costruisce, un **bug** si riproduce prima di correggerlo.
- **🤖 Dagli una mappa, torna dopo.** `/trailhead:auto` lavora una mappa senza presidio, fino a quattro slot in parallelo, e lascia un report, i ticket che hanno bisogno di te e i commit da pushare.
- **👥 Fatto per i team.** Persone e agenti condividono una frontier, un ticket a testa. Metti in pausa, riprendi o dividi un ticket, e porta avanti più mappe affiancate.
- **🎨 Mockup e accettazione.** Vedi la schermata prima che venga scritta, e chiudi una funzionalità solo dopo averla provata come farebbe un utente.
- **🛡️ Self-contained, con le guardie.** Niente altro da installare: trailhead ha i propri agent del motore e tredici hook di guardia, su Claude Code e Codex CLI. Può anche suggerire una skill installabile adatta al lavoro, senza mai installarla senza il tuo sì.

<br>

## ⚙️ Come si costruisce un ticket

Ogni ticket build percorre lo stesso ciclo disciplinato, e ogni passo è un commento sul ticket, così il ragionamento resta accanto al lavoro.

<img src="assets/readme/engine.svg" width="100%" alt="Discuss, plan, execute, verify">

<br>

## 🖥️ Dal vivo in Claude Code

La mod inclusa mette la mappa accanto alla conversazione: i tuoi ticket in corso, ciò che aspetta te e la frontier con un pulsante `work` per ogni ticket. Una banda sopra il prompt mostra il ticket in gioco, e la sessione prende il suo nome.

<img src="assets/screenshots/map-panel.png" width="560" alt="Il pannello della mappa: mappe aperte, in corso, needs you, la frontier con un pulsante work per ticket, UAT, in pausa, bloccati e il burn-down">

<img src="assets/screenshots/work-state-band.png" width="560" alt="La banda della pipeline sopra il prompt e la voce di stato trailhead sotto">

- **📍 Sai sempre dove sei.** La banda mostra il ticket in gioco e il suo step: discuss, plan, execute, verify.
- **▶️ Si parte con un clic.** Ogni ticket della frontier ha un pulsante `work` che pulisce il contesto e lo avvia.
- **📉 Lo vedi calare.** Il burn-down segue i ticket aperti dal primo fino alla destinazione.

<br>

## 🚀 Per iniziare

Ti servono la [`gh` CLI](https://cli.github.com) autenticata e un repo GitHub. Sei nuovo a Git e GitHub? [Parti da qui](https://trailhead.marcomigozzi.it/docs/getting-started#new-to-git-and-github).

```bash
# Plugin Claude Code
/plugin marketplace add ToRvaLDz/trailhead
/plugin install trailhead@trailhead

# oppure con npm, per Claude Code o Codex CLI (Node 18+)
npx @marcomigozzi/trailhead
```

Poi riavvia l'agente e dagli una destinazione:

```bash
/trailhead:new "un'app di prenotazione per la mia palestra di arrampicata"   # traccia una mappa da un'idea
/trailhead:adopt                                                            # o adotta un codebase esistente
/trailhead:work                                                             # lavora il prossimo ticket della frontier
```

Su Codex il punto d'ingresso è `$trailhead`. Tutte le opzioni sono in [Getting started](https://trailhead.marcomigozzi.it/docs/getting-started).

<br>

## 📚 Per saperne di più

La documentazione è in inglese.

- 🧠 [**Core concepts**](https://trailhead.marcomigozzi.it/docs/concepts): mappe, frontier, fog, ancore
- 🔄 [**Workflow**](https://trailhead.marcomigozzi.it/docs/workflow): il ciclo di vita e un esempio completo
- ⌨️ [**Commands**](https://trailhead.marcomigozzi.it/docs/commands): tutti i 26 verbi
- 👥 [**Working as a team**](https://trailhead.marcomigozzi.it/docs/teamwork): prenotazione, isolamento, cattura dalla CI
- 🎨 [**Design mockups**](https://trailhead.marcomigozzi.it/docs/design): vederlo prima di costruirlo
- ⚙️ [**Configuration**](https://trailhead.marcomigozzi.it/docs/configuration): modelli, TDD, isolamento

<br>

## 🙏 Ringraziamenti

trailhead unisce due idee che risolvono ciascuna metà del problema: una mappa di decisioni per *avviare* un progetto e un motore disciplinato per *costruirlo*. È una metodologia originale e self-contained **ispirata da** esse. Non copia né ridistribuisce il loro codice, e non invoca nessuna delle loro skill; reimplementa le idee come propri protocolli inline:

- **[Matt Pocock](https://www.aihero.dev)**: per **Wayfinder**, il cui modello map / frontier / fog-of-war è la spina dorsale della metà di pianificazione di trailhead, e le cui skill `grilling`, `domain-modeling`, `prototype`, `research` e `tdd` hanno plasmato le tecniche inline di trailhead. Vedi [`mattpocock/skills`](https://github.com/mattpocock/skills).
- **Il team [open-gsd](https://github.com/open-gsd/gsd-core)**: per **GSD**, il cui ciclo `discuss → plan → execute → verify`, il modello di cattura, il codebase mapping e il debugging sistematico sono il motore della metà di costruzione di trailhead.

Grazie. Se ti piacciono queste idee, metti una star e usa gli originali: vanno molto più in profondità dei protocolli compatti di trailhead.

<div align="center">
<br>

MIT © Marco Migozzi ([@ToRvaLDz](https://github.com/ToRvaLDz)) · [trailhead.marcomigozzi.it](https://trailhead.marcomigozzi.it)

</div>
