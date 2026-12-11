import Constants from 'expo-constants';

export type WhatsNewItem = { title: string; body: string };
export type WhatsNewRelease = { version: string; items: WhatsNewItem[] };

/** Dal più vecchio al più nuovo. version = expo.version in app.json, es. "1.0.3" */
export const WHATS_NEW_RELEASES: readonly WhatsNewRelease[] = [
  {
    version: '1.0.3',
    items: [
      {
        title: 'Guida e domande frequenti',
        body: 'In Home, il ? apre la guida quando vuoi. Nelle Impostazioni trovi le domande frequenti, con le foto.',
      },
      {
        title: 'Frasi pronte sul +',
        body: 'Tocchi + e c’è già un testo. Salvalo così, oppure scrivi tu.',
      },
      {
        title: 'Ripeti un pezzo',
        body: 'Sull’ascolto tocca A dove ricominciare e B dove fermarti. Quel pezzo si ripete da solo.',
      },
      {
        title: 'Player a linguetta',
        body: 'Scorri in basso sul titolo: resta una barra sottile e l’ascolto continua. Toccala per riaprire il player.',
      },
      {
        title: 'Aggiorna l’album',
        body: 'In un album Drive, Aggiorna cerca i brani nuovi e te lo dice. Se stai ascoltando, non interrompe il pezzo.',
      },
      {
        title: 'Ascolto più stabile',
        body: 'Meno interruzioni mentre scarichi un brano o cambi pezzo. La linguetta resta in basso anche nelle playlist.',
      },
      {
        title: 'Scegli da Drive',
        body: 'Su un telefono nuovo o dopo una reinstallazione, i brani da Drive arrivano di nuovo sul telefono.',
      },
      {
        title: 'Accesso su Android',
        body: 'Dopo Continua con Google torni nell’app. Se non hai ancora un account email su questo telefono, creane uno.',
      },
    ],
  },
  {
    version: '1.0.4',
    items: [
      {
        title: 'Player in album',
        body: 'In basso il player è più chiaro sulla lista. Da aperto vedi l’onda piccola e i tasti su una riga, con + al centro. Tocca il titolo per la pagina audio intera.',
      },
      {
        title: 'Esci ed Elimina account',
        body: 'In fondo alle Impostazioni trovi due pulsanti chiari: Esci, oppure Elimina account. Le altre voci sono in sezioni che apri e chiudi.',
      },
      {
        title: 'Google e Drive su Android',
        body: 'Su Android, dopo Continua con Google torni nell’app. Se il download da Drive resta fermo, puoi annullarlo e riprovare.',
      },
      {
        title: 'L’album riparte da lì',
        body: 'Tocchi Play su un album e riparte dal brano e dal punto dove ti eri fermato, anche dopo aver chiuso l’app.',
      },
      {
        title: 'Ascolto più solido su iPhone',
        body: 'Meno chiusure improvvise quando lasci l’app in sottofondo o passi a un’altra app, anche se stavi ascoltando.',
      },
      {
        title: 'Album più pulito',
        body: 'Sotto il titolo restano copertina e lista. Le spiegazioni le apri con i accanto a Tracce. Se c’è qualcosa da scaricare, il pulsante in alto pulsa.',
      },
      {
        title: 'Titolo più lungo in lista',
        body: 'Nella lista il nome del brano ha più spazio. Il tempo sta sulla riga sotto, prima del nome dell’album.',
      },
      {
        title: 'Aggiorna da Drive',
        body: 'Tocchi Aggiorna e controlla questo album subito. Arrivano anche le versioni (01, 02, 03). Se non c’è niente di nuovo, te lo dice una volta.',
      },
      {
        title: 'Aggiorna più pronto',
        body: 'Tocchi Aggiorna e controlla questo album subito. Non aspetta che gli altri album finiscano di allinearsi.',
      },
      {
        title: 'Appunto per intero',
        body: 'Tieni premuto un appunto sull’onda, anche sul dettaglio: lo leggi tutto, anche se sul fumetto è tagliato.',
      },
      {
        title: 'Continua con Google',
        body: 'Su Android, tocca Continua con Google, scegli l’account e torni nell’app. Chiudi ReWavier e riaprila due volte: arriva l’aggiornamento, senza aspettare il Play Store.',
      },
    ],
  },
  {
    version: '1.0.5',
    items: [
      {
        title: 'Rispondi nella chat',
        body: 'Tocchi un appunto e vedi la conversazione: i tuoi messaggi a destra, gli altri a sinistra. Rispondi c’è già dal primo. Salva e l’ascolto riparte.',
      },
      {
        title: 'Continua con Google su Android',
        body: 'Tocchi Continua con Google, scegli l’account e torni nell’app. Poi Collega Google Drive: chiudi ReWavier, riaprila due volte e riprova.',
      },
      {
        title: 'Cartelle album in comune',
        body: 'Metti insieme le versioni di un brano o cambi l’ordine: resta in un file nascosto su Drive. Chi apre l’album lo riceve; al primo ingresso non si resetta.',
      },
      {
        title: 'Cartelle versioni di nuovo',
        body: 'Le cartelle di file restano insieme. Anche aperte: tieni premuto sulla cartella e spostala; le versioni sotto la seguono. Il play resta sul ▶.',
      },
      {
        title: 'Album più compatto',
        body: 'Il nome sta in alto. Sotto la copertina restano l’ordine A→Z e quante tracce ci sono, poi la lista. Sulle righe non si ripete il nome dell’album.',
      },
      {
        title: 'Brani da Drive',
        body: 'Tocchi Scegli o Aggiorna: se un brano fallisce, gli altri arrivano lo stesso. Quelli già in lista ma senza file sul telefono si scaricano al ripasso.',
      },
      {
        title: 'Album Drive più stabile',
        body: 'Apri l’album: la lista non salta più a ogni brano. Aggiorna non si ferma se tocchi di nuovo il tasto. Un mix nuovo su Drive si scarica anche mentre ascolti.',
      },
      {
        title: 'Drive in automatico',
        body: 'Riapri l’app o resti dentro: gli album su Drive si controllano da soli. Sotto il titolo vedi quanti brani mancano, senza la lista che balla.',
      },
      {
        title: 'Google Drive da rinnovare',
        body: 'Se Drive non risponde, in Home il banner ti porta in Impostazioni. Tocca Google Drive e spunta tutte le caselle, poi riprova l’album.',
      },
      {
        title: 'Libreria senza doppioni Drive',
        body: 'Quando su Drive arriva un mix nuovo, aggiorniamo il brano che c’è già e togliamo le copie vecchie dalla Libreria.',
      },
      {
        title: 'Trascina più chiaro',
        body: 'Nell’album, se sposti un brano vedi “Sposta qui”. Sopra un altro: “Crea cartella”. Sopra una cartella (anche chiusa): “Metti nella cartella”. Due cartelle: “Unisci cartelle”.',
      },
      {
        title: 'Mix nuovo da Drive',
        body: 'Se sostituisci un brano su Drive, ReWavier se ne accorge e lo scarica da solo. Gli appunti del mix vecchio si nascondono; sul nuovo puoi scriverne altri.',
      },
      {
        title: 'Elimina un appunto',
        body: 'Tieni premuto un appunto sull’onda, o aprilo: c’è Elimina. Lo togli del tutto, non solo lo nascondi.',
      },
      {
        title: 'Un titolo sull’appunto',
        body: 'Sull’appunto, Conversazione sta solo in alto. Non si ripete sopra il messaggio.',
      },
      {
        title: 'Chi ha scritto',
        body: 'Nella lista vedi i pallini con iniziale e colore di chi ha scritto. Se non scegli un colore in Impostazioni, te ne assegna uno da solo.',
      },
      {
        title: 'Zoom sull’onda',
        body: 'Con due dita ingrandisci o rimpicciolisci il dettaglio: l’ascolto non salta più.',
      },
      {
        title: 'Fumetto e segnalibro',
        body: 'Tocchi il fumetto: si apre la nota e parte da lì. Tocchi solo il segnalibro rosso: parte da quel punto, senza aprire la nota.',
      },
      {
        title: 'Ascolto più stabile su Android',
        body: 'Meno chiusure improvvise quando cambi brano o scarichi da Drive, anche con nomi file strani.',
      },
      {
        title: 'Cartella condivisa che resta',
        body: 'Su Android, se riapri l’app o la tiri fuori dallo sfondo, l’album da Drive della band resta. Non serve ricollegare la cartella ogni volta.',
      },
      {
        title: 'Scorri il dettaglio',
        body: 'Appoggia un dito sull’onda ingrandita e trascina a destra o sinistra per cercare gli appunti. L’ascolto continua senza salti.',
      },
      {
        title: 'Fumetti più chiari',
        body: 'Quando molti appunti sono vicini, i fumetti si spostano in verticale così li leggi tutti.',
      },
      {
        title: 'Tag con @',
        body: 'Nell’appunto scrivi @ e scegli chi è in questo album — anche chi non ha ancora scritto un appunto. Se ti taggano, la campanella in alto ha un pallino: tocca e parti da quel momento.',
      },
      {
        title: 'Notifiche sul telefono',
        body: 'Se ti taggano, puoi ricevere l’avviso anche fuori dall’app. Attivalo in Impostazioni → Notifiche. Tocca l’avviso e parti da quel momento.',
      },
      {
        title: 'Apertura su Android',
        body: 'Se ReWavier si chiudeva subito all’apertura, riaprila dopo questo aggiornamento: parte di nuovo. Le notifiche fuori dall’app arrivano con la versione del Play Store.',
      },
      {
        title: 'Membri dell’album',
        body: 'Tocca i accanto all’album: vedi chi c’è, con nome e email. Puoi scegliere un colore per ciascuno: vale in questo album per tutti.',
      },
      {
        title: 'Nomi corretti',
        body: 'Se un nome era scritto male (es. accenti strani), l’app lo sistema da sola. In @ e in Membri ogni persona compare una volta sola.',
      },
      {
        title: 'Album che restano',
        body: 'Su Android gli album restano dopo che chiudi l’app o la metti in sottofondo. Non spariscono più: non serve ricaricarli da Drive.',
      },
      {
        title: 'Una cartella, un album',
        body: 'La stessa cartella Google non crea più album doppi. Se ne vedi più di uno, all’apertura restano uniti in uno solo.',
      },
      {
        title: 'Appunti riconoscibili',
        body: 'Nel dettaglio e nella conversazione, ogni fumetto ha lo stesso colore della persona che lo ha scritto.',
      },
      {
        title: 'Ascolto lungo più stabile',
        body: 'Puoi lasciare un brano in ascolto mentre scorri il dettaglio. La testina fuori schermo non appesantisce più l’app.',
      },
      {
        title: 'Avvisi su Android',
        body: 'Se ti taggano, l’avviso fuori dall’app arriva anche su Android. In Impostazioni → Notifiche tieni attive le notifiche sul telefono; se manca il permesso, aprilo dalle impostazioni del telefono.',
      },
      {
        title: 'Saluto in Home',
        body: 'Su schermi stretti il “Buonasera” resta su una riga e il tuo nome sotto, senza spezzarsi a metà.',
      },
      {
        title: 'Login Google più corto',
        body: 'Con Continua con Google autorizzi account e Drive in un solo passaggio. Nel primo avvio non chiediamo di nuovo Drive né un popup di conferma.',
      },
      {
        title: 'Aggiorna e appunti',
        body: 'Tocchi Aggiorna e gli appunti dei compagni arrivano prima del messaggio. Se c’è qualcosa di nuovo, te lo dice; se è già tutto sul telefono, te lo dice dopo aver controllato.',
      },
      {
        title: 'Doppio tocco: dall’inizio',
        body: 'Su un brano, tocca due volte: riparte dall’inizio. Un tocco solo riprende da dove ti eri fermato.',
      },
      {
        title: 'Appunti nell’album',
        body: 'Sotto la copertina dell’album vedi gli appunti come sulla panoramica: tocca uno e parti da quel momento.',
      },
      {
        title: 'Home più chiara',
        body: 'La ricerca sta subito sotto il saluto. Playlist, Album e Libreria sono su una riga sola, con il numero in piccolo su ogni tasto.',
      },
      {
        title: 'Mix nuovo sul telefono',
        body: 'Se carichi un file nuovo su Drive al posto di uno vecchio, il telefono lo scarica da solo in background. Non serve toccare Aggiorna.',
      },
      {
        title: 'Brani nuovi da Drive',
        body: 'Metti un file nuovo nella cartella dell’album: quando apri l’album, la lista e il download partono da soli. Aggiorna resta se serve forzare un controllo.',
      },
      {
        title: 'Cassetta nel player',
        body: 'Nel player in basso parti dalla cassetta: le righe a penna sono gli appunti, toccane una per andare a quel punto. Scorri per l’onda e per il testo. Due tasti ripetono il brano o tutto l’album.',
      },
      {
        title: 'Resta aperta in standby',
        body: 'Con la schermata spenta l’audio continua, ma la cassetta e i contatori non tengono più il telefono sveglio inutilmente.',
      },
      {
        title: 'Comandi dall’autoradio',
        body: 'Mentre ascolti, play, stop, brano avanti e indietro funzionano dal mini player di iOS e dai tasti Bluetooth dell’autoradio.',
      },
      {
        title: 'Cassetta più compatta',
        body: 'Nel player in basso la cassetta occupa meno spazio: vedi la metà superiore con l’etichetta e le bobine, con movimento più fluido.',
      },
      {
        title: 'Comandi dall’autoradio',
        body: 'Mentre ascolti, play, stop, brano avanti e indietro funzionano dal mini player di iOS e dai tasti Bluetooth dell’autoradio.',
      },
      {
        title: 'Cassetta più compatta',
        body: 'Nel player in basso la cassetta occupa meno spazio: vedi la metà superiore con l’etichetta e le bobine, con movimento più fluido.',
      },
      {
        title: 'Sostituisci file su Drive',
        body: 'Da Sostituisci file, il mix nuovo va subito nella cartella Drive dell’album. Chi ha la cartella lo riceve al prossimo aggiornamento.',
      },
      {
        title: 'Niente copie “2”',
        body: 'Quando aggiorni un brano, ReWavier sostituisce lo stesso file: non crea più doppioni tipo “brano 2”. I file dell’onda restano solo sul telefono.',
      },
      {
        title: 'Mix nuovo anche in ascolto',
        body: 'Se su Drive c’è un mix più nuovo, il telefono lo scarica anche mentre stai ascoltando quel brano: non resta più la versione vecchia finché non lo sostituisci a mano.',
      },
      {
        title: 'Fine ai file “2” e “3”',
        body: 'ReWavier riscrive sempre lo stesso nome del brano. All’apertura toglie le copie vecchie tipo “brano 2” o “brano 3” (anche su Drive) e i loro appunti.',
      },
      {
        title: 'Una riga per brano',
        body: 'Se nella cartella Drive compare due volte lo stesso brano, in lista ne vedi uno solo. Aggiorna sistema da solo l’album.',
      },
      {
        title: 'Condividi un brano',
        body: 'Nel menu ⋯ di un brano tocca Condividi: scegli Mail, File o un’altra app. Serve che il brano sia già sul telefono.',
      },
    ],
  },
];

/** Versione app da expo-constants (Constants.expoConfig?.version ?? '1.0.0') */
export function appVersion(): string {
  return Constants.expoConfig?.version ?? '1.0.0';
}

/**
 * Confronta semver major.minor.patch (stringhe tipo 1.0.3).
 * Ritorna <0 se a<b, 0 se uguali, >0 se a>b. Non lanciare.
 */
export function compareAppVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < 3; i += 1) {
    const delta = left[i]! - right[i]!;
    if (delta !== 0) {
      return delta;
    }
  }
  return 0;
}

/**
 * Item da mostrare: tutte le release con version > seenVersion (se seenVersion assente, tutte).
 * Se seenVersion === appVersion() → [].
 */
export function unseenWhatsNew(seenVersion: string | undefined): WhatsNewItem[] {
  if (seenVersion === appVersion()) {
    return [];
  }
  const items: WhatsNewItem[] = [];
  for (const release of WHATS_NEW_RELEASES) {
    if (seenVersion === undefined || compareAppVersions(release.version, seenVersion) > 0) {
      items.push(...release.items);
    }
  }
  return items;
}

function versionParts(value: string): [number, number, number] {
  const raw = typeof value === 'string' ? value.trim().split('.') : [];
  return [numericPart(raw[0]), numericPart(raw[1]), numericPart(raw[2])];
}

function numericPart(token: string | undefined): number {
  if (!token) {
    return 0;
  }
  const match = /^(\d+)/.exec(token);
  if (!match) {
    return 0;
  }
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : 0;
}
