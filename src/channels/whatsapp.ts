import { exec } from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * Fragmento de JID a espelhar cru no log, antes de qualquer filtro.
 *
 * Vazio desliga, e esse é o padrão: isto é instrumento de diagnóstico, não
 * telemetria. Ligar grava `key` inteira no log — não deixe ligado de rotina.
 */
const DEBUG_JID = (
  process.env.DEBUG_JID ||
  readEnvFile(['DEBUG_JID']).DEBUG_JID ||
  ''
).trim();
// ⚠️ `readEnvFile`, não só `process.env`: o processo do app NÃO recebe o `.env`
// pelo ambiente — o `ecosystem.config.cjs` define só `NODE_ENV`. Com
// `process.env` sozinho, o instrumento nasceria desligado e eu concluiria "o
// evento não chega" a partir de um log que nunca foi ligado. É a terceira vez
// que esta pegadinha aparece: criou o `garanteCredenciais` em `vagas.ts`, quase
// deixou o modelo do classificador inerte em 04/11, e voltou aqui.

import qrcodeTerminal from 'qrcode-terminal';

import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  type WASocket,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';

import {
  ASSISTANT_HAS_OWN_NUMBER,
  BOT_MARK,
  GROUPS_DIR,
  STORE_DIR,
  isBotText,
} from '../config.js';
import {
  marcadorDeAudio,
  textoParaAgente,
  transcreveAudio,
} from '../audio-transcribe.js';
import { readEnvFile } from '../env.js';
import { politicaDeRotacao } from '../rotacao-jsonl.js';
import {
  avaliaContato,
  chaveTelefone,
  type LinhaSla,
} from '../contato-novo.js';
import { destinoDaRevisao, emObservacao } from '../revisao-humana.js';
import {
  referralDeMensagem,
  temAlgumSinal,
  type ReferralDeAnuncio,
} from '../ctwa.js';

const envConfig = readEnvFile(['WHATSAPP_PAIRING_NUMBER', 'WHATSAPP_QR_FILE']);

/**
 * Caminho onde gravar o QR de vinculação, em texto desenhado.
 *
 * Existe porque o pareamento por NÚMERO falhou três vezes no aparelho do
 * atendimento em 04/10/2026: o código era gerado, vivia os 2m40s e expirava
 * sem o celular conseguir completar ("não foi possível conectar"). O QR é outro
 * caminho no WhatsApp e não depende daquele fluxo.
 *
 * Vazio desliga, e aí vale o pareamento por número. Quando ligado, NÃO se pede
 * código: os dois fluxos disputariam a mesma vinculação.
 */
const QR_FILE =
  process.env.WHATSAPP_QR_FILE || envConfig.WHATSAPP_QR_FILE || '';
const PAIRING_NUMBER =
  process.env.WHATSAPP_PAIRING_NUMBER ||
  envConfig.WHATSAPP_PAIRING_NUMBER ||
  '558681512111';
import { getLastGroupSync, setLastGroupSync, updateChatName } from '../db.js';
import { primeiraVez } from '../janela-de-ids.js';
import { janelaDaLara, wantsSoForaDoExpediente } from '../expediente.js';
import { logger } from '../logger.js';
import { PrimeiroOpen } from '../primeiro-open.js';
import {
  VigiaDeDescriptografia,
  type PlacarDeEntrada,
} from '../vigia-descriptografia.js';
import type {
  Channel,
  OnInboundMessage,
  OnChatMetadata,
  RegisteredGroup,
  ResultadoDoEnvio,
} from '../types.js';
import { registerChannel, type ChannelOpts } from './registry.js';

const GROUP_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
// Rotação dos jsonl de captura (ver rotateJsonl): só checa de vez em quando pra
// não dar statSync a cada mensagem.
//
// ⛔ QUANTO SE GUARDA MUDOU DE LUGAR, em 10/12/2026, para `rotacao-jsonl.ts`.
// Era uma constante só, de 48h, dimensionada quando o único leitor do
// `atendimento_sla.jsonl` olhava 12 horas. O CRM passou a ler 70 dias do mesmo
// arquivo e a poda de 48h estava a semanas de apagá-los em silêncio. O porquê
// inteiro, e por que subir a global seria errado, estão lá.
const JSONL_ROTATE_CHECK_EVERY = 200;
const waLogger = {
  level: 'info',
  trace: (...args: unknown[]) => logger.debug({ args }, 'baileys trace'),
  debug: (...args: unknown[]) => logger.debug({ args }, 'baileys debug'),
  info: (...args: unknown[]) => logger.info({ args }, 'baileys info'),
  warn: (...args: unknown[]) => logger.warn({ args }, 'baileys warn'),
  error: (...args: unknown[]) => logger.error({ args }, 'baileys error'),
  fatal: (...args: unknown[]) => logger.fatal({ args }, 'baileys fatal'),
  child: () => waLogger,
};

export interface WhatsAppChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  registeredGroups: () => Record<string, RegisteredGroup>;
  /**
   * ⛔ A POLÍTICA DE EGRESSO, injetada pelo host.
   *
   * Todo envio a um jid — texto, imagem, documento, presença e o flush da fila
   * de reconexão — passa por aqui antes de tocar o socket. O canal não decide
   * política: ele só garante que ninguém sai sem ser perguntado.
   *
   * O host decide porque é ele que sabe a pasta de cada alvo. Sem a função
   * injetada, tudo é permitido — instalação sem observação não muda em nada.
   */
  podeEntregar?: (opts: {
    alvo: string;
    origem?: string;
    tipo: 'texto' | 'imagem' | 'documento' | 'presenca';
  }) => boolean;
  /** Registra uma DM de paciente numa pasta de observação. Ver `dmObservacaoFolder`. */
  /**
   * ⛔ CAPTURA ACONTECEU, independente de virar turno.
   *
   * A vigia de `vigia-captura.ts` mede CAPTURA, não turnos — ela existe para
   * detectar que a observação parou de observar. Até 16/12/2026 ela era
   * alimentada só dentro de `onMessage`, e o comentário em `index.ts` dizia o
   * porquê: "este é o ponto por onde TODA mensagem passa".
   *
   * O gate de contato novo quebrou esse invariante: contato conhecido faz
   * `continue` antes do `onMessage`, e a vigia passou a acusar "475 min sem
   * captura" com pacientes escrevendo o tempo todo. Falso alarme que, pior,
   * treina a pessoa a ignorar o alarme de verdade.
   */
  registraCaptura?: (chatJid: string) => void;
  registraDmEmObservacao?: (
    chatJid: string,
    folder: string,
    desdeIso: string,
  ) => void;
  // Per-instance overrides (used for secondary connections)
  authSubDir?: string; // auth dir under STORE_DIR, defaults to 'auth'
  pairingNumber?: string; // phone number for pairing, defaults to PAIRING_NUMBER
  groupFolderOwner?: string; // when set, this instance is outbound-only for this group folder
  /**
   * Pasta para onde as DMs de paciente deste número vão, em MODO OBSERVAÇÃO.
   *
   * Quando definida, a instância deixa de ser estritamente outbound: as DMs
   * passam a virar turno de agente, a Lara calcula a resposta e ela vai para o
   * destino da revisão. A pasta tem de estar em `OBSERVACAO_FOLDERS`, e é a
   * trava do `aprova` que garante que nada volta ao paciente.
   *
   * Decisão do Thiago em 19/10/2026: "quero ler o que o paciente fala na DM e
   * enviar a resposta no grupo de testes em caráter observatório".
   *
   * ⚠️ Sem esta opt o comportamento é o de antes, e é o seguro: nenhum inbound
   * vira turno. Não ligue sem a pasta estar em observação.
   */
  dmObservacaoFolder?: string;
}

/**
 * Esta mensagem vira turno de observação?
 *
 * Extraída da `processaDmsEmObservacao` para poder ser testada: a decisão é a
 * parte que importa, e dentro da classe ela exigiria um socket do baileys.
 *
 * As quatro recusas, e por que cada uma existe:
 *
 * - `tipo !== 'notify'` — 'append' é sincronização de HISTÓRICO. Numa
 *   reconexão, que acontece, a Lara classificaria conversa de semanas atrás.
 * - `fromMe` — nessas DMs quem mais escreve é a SECRETÁRIA. Tratar a resposta
 *   dela como turno do paciente faria a Lara classificar a própria clínica, e o
 *   eco `fromMe` é justamente o que mede o SLA, então chega aqui sempre.
 * - antes do PISO — mesmo em 'notify' o baileys entrega o que ficou offline
 *   enquanto o processo estava fora. "Só mensagens novas" (Thiago, 19/10/2026).
 * - `@g.us` — grupo neste número não é conversa de paciente.
 */
/**
 * O JID de telefone da conversa, quando o stanza o traz — ou `''`.
 *
 * ⛔ Pura e exportada para ter teste. A decisão é de uma linha e o custo de
 * errá-la foi uma noite de diagnóstico: DM no número principal passou a chegar
 * com `remoteJid` = `<lid>@lid` e o telefone em `remoteJidAlt`, o host casou a
 * conversa pelo LID, não achou pasta nenhuma, e a mensagem sumiu sem erro.
 *
 * ⚠️ Só vale quando é LID. Em grupo (`@g.us`) e em DM já endereçada por
 * telefone, devolve `''` e o chamador segue pelo `translateJid` — que é o
 * caminho que sempre funcionou e não deve mudar de comportamento.
 */
export function jidDaConversa(key: {
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
}): string {
  const bruto = key.remoteJid || '';
  if (!bruto.endsWith('@lid')) return '';
  return key.remoteJidAlt || '';
}

export function aceitaDmDeObservacao(m: {
  tipo?: string;
  fromMe?: boolean;
  rawJid?: string | null;
  timestampMs: number;
  piso: number;
}): boolean {
  if (m.tipo && m.tipo !== 'notify') return false;
  // ⚠️ `fromMe` ENTRA, desde 22/10/2026.
  //
  // Até aqui a linha era `if (m.fromMe) return false`, e a intenção estava
  // certa: a secretária não é o paciente, e tratar a resposta dela como turno
  // faria a Lara responder à própria clínica. Mas a linha fazia DUAS coisas —
  // não disparar e não VER —, e a segunda estragou a semana de observação: a
  // Lara lia metade do diálogo. Na primeira conversa real, 21/10, a paciente
  // respondeu "Particular" e "Como faço?" à SECRETÁRIA, e a Lara, que nunca viu
  // o que a secretária disse, produziu resposta fora de contexto.
  //
  // Quem impede o turno agora é o host, em `index.ts`: numa DM observada, um
  // lote só de `is_from_me` não dispara. Aqui a mensagem é só gravada.
  if (!m.rawJid || m.rawJid === 'status@broadcast') return false;
  if (m.rawJid.endsWith('@g.us')) return false;
  if (!Number.isFinite(m.timestampMs) || m.timestampMs < m.piso) return false;
  return true;
}

/**
 * A instância outbound-only pode GRAVAR esta conversa?
 *
 * ⛔ SÓ GRUPO REGISTRADO. É a linha que sustenta a regra mais importante do
 * sistema: o agente não fala com paciente. DM continua passando apenas pela
 * captura passiva, que não vira turno. Afrouxar o `@g.us` reabre esse caminho,
 * e por isso existe teste para a DM ser recusada.
 */
export function guardaNaSecundaria(m: {
  chatJid: string;
  registrado: boolean;
}): boolean {
  if (!m.chatJid.endsWith('@g.us')) return false;
  return m.registrado;
}

/**
 * `is_bot_message` para o que a instância outbound-only grava.
 *
 * ⚠️ `fromMe` É DELIBERADAMENTE IGNORADO, e esta é a sutileza que tornaria a
 * correção inútil em silêncio. Nesta instância o `fromMe` vale tanto para o
 * que o pipeline publica quanto para o que uma PESSOA digita no celular da
 * clínica. Marcar os dois como bot faria o `getNewMessages` — que filtra
 * `is_bot_message = 0` — descartar justamente o "@Andy emitir as notas" que
 * motivou a mudança: a mensagem entraria no banco e nunca viraria turno.
 */
export function marcaDeBotNaSecundaria(m: {
  content: string;
  enviadoPorNos: boolean;
}): boolean {
  return isBotText(m.content) || m.enviadoPorNos;
}

export class WhatsAppChannel implements Channel {
  private readonly inicioDaObservacao: number;
  name: string;

  private sock!: WASocket;
  private connected = false;
  /**
   * Código de pareamento já pedido nesta conexão.
   *
   * O baileys emite `connection.update` com `qr` a cada ~20s enquanto espera
   * autenticação, e pedir um código em cada evento tem duas consequências, as
   * duas ruins: cada código novo invalida o anterior, e **um humano não digita
   * 8 caracteres num celular em 20 segundos**. Pior, em 04/10/2026 o app seguiu
   * pedindo código DEPOIS de `registered: true` ter sido gravado, e o vínculo
   * recém-criado morreu com 401 no boot seguinte.
   *
   * Então o código é pedido uma vez por conexão. A janela passa a ser a do
   * WhatsApp, não os 20s do refresh.
   */
  private pairingCodeRequested = false;
  private lidToPhoneMap: Record<string, string> = {};
  /**
   * Uma por instância: as sessões Signal são independentes, e a falha de
   * descriptografia é da sessão, não do número que mandou.
   */
  private readonly vigia = new VigiaDeDescriptografia();

  /**
   * O placar de entrada desta instância. Ver `vigia-descriptografia.ts`.
   *
   * ⚠️ POR INSTÂNCIA, e é o ponto. O aviso de 22/10/2026 nomeia a secundária
   * (`whatsapp_atendimento-dra-marina`) e a DM da Marina está na principal —
   * um número só somaria as duas e esconderia a que quebrou atrás da que
   * funciona.
   */
  placarDeEntrada(agora: number = Date.now()): PlacarDeEntrada {
    // ⛔ VARRE ANTES DE LER, e é o conserto de 21/12/2026 — o defeito que teria
    // deixado o alarme novo inerte no dia em que ele nasceu.
    //
    // `expirados` só rodava dentro do `messages.upsert`, ou seja, a falha só
    // era contabilizada se OUTRA mensagem chegasse depois dela. E a tempestade
    // de `Bad MAC` é em RAJADA: medido às 23:00 de 21/12, 77 erros na
    // reconexão e nada depois — o socket replica a fila, falha tudo e cala.
    // As falhas da última rajada ficavam penduradas para sempre, sem virar
    // perda, justamente no estado que o alarme existe para enxergar.
    this.varreDescriptografia(agora);
    return this.vigia.placar(agora);
  }

  /** Converte em perda o que passou da graça sem versão legível, e loga. */
  private varreDescriptografia(agora: number): void {
    for (const perdida of this.vigia.expirados(agora)) {
      logger.warn(
        { instancia: this.name, ...perdida },
        'Mensagem chegou e nunca descriptografou — conteúdo perdido',
      );
    }
  }
  /**
   * A continuação do `connect()`. Mora aqui, e não num parâmetro de
   * `connectInternal`, porque a reconexão esquecia de repassá-la — ver
   * `primeiro-open.ts`.
   */
  private readonly primeiroOpen = new PrimeiroOpen();
  // ⚠️ `origem` fica na fila de propósito: item enfileirado antes e entregue
  // depois da reconexão é o caso que nenhuma trava no fluxo pega, e a política
  // tem de ser reavaliada no instante do envio, não no do enfileiramento.
  private outgoingQueue: Array<{ jid: string; text: string; origem?: string }> =
    [];
  private flushing = false;
  private groupSyncTimerStarted = false;
  private jsonlAppends: Record<string, number> = {};
  // Rede de segurança para a classificação do echo: se a marca invisível for
  // removida em trânsito, o id ainda identifica a mensagem como nossa. Sem
  // isso, a falha seria o bot respondendo a si mesmo em loop.
  private sentIds = new Set<string>();

  private opts: WhatsAppChannelOpts;

  constructor(opts: WhatsAppChannelOpts) {
    this.opts = opts;
    // O piso da observação: nada anterior a este instante vira turno. Ver
    // `processaDmsEmObservacao`.
    this.inicioDaObservacao = Date.now();
    this.name = opts.groupFolderOwner
      ? `whatsapp:${opts.groupFolderOwner}`
      : 'whatsapp';
  }

  async connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.primeiroOpen.arma(resolve);
      this.connectInternal().catch(reject);
    });
  }

  private async connectInternal(): Promise<void> {
    const authSubDir = this.opts.authSubDir ?? 'auth';
    const pairingNumber = this.opts.pairingNumber ?? PAIRING_NUMBER;
    const authDir = path.join(STORE_DIR, authSubDir);
    fs.mkdirSync(authDir, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    const { version } = await fetchLatestWaWebVersion({}).catch((err) => {
      logger.warn(
        { err },
        'Failed to fetch latest WA Web version, using default',
      );
      return { version: undefined };
    });
    this.sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, waLogger),
      },
      printQRInTerminal: false,
      logger: waLogger,
      browser: Browsers.macOS('Chrome'),
    });

    this.sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        if (QR_FILE) {
          // Desenhado aqui, na VM, de propósito: o QR se renova a cada ~20s, e
          // trazer a string crua para desenhar do outro lado gastaria uma ida a
          // mais da janela de quem vai escanear.
          qrcodeTerminal.generate(qr, { small: true }, (desenho: string) => {
            try {
              const tmp = `${QR_FILE}.tmp`;
              fs.writeFileSync(
                tmp,
                `gerado ${new Date().toISOString()}\n\n${desenho}\n`,
              );
              fs.renameSync(tmp, QR_FILE);
              // A string crua também, para quem quiser desenhar o QR de outro
              // jeito. QR em caracteres de terminal depende da fonte e do
              // tamanho da tela, e no aparelho do atendimento não escaneou.
              //
              // ⚠️ Esta string AUTORIZA vincular um dispositivo à conta. Ela
              // fica no disco da VM e não vai para serviço nenhum: publicá-la
              // em qualquer lugar alcançável daria a conta a quem abrisse o
              // link.
              const bruto = `${QR_FILE}.raw`;
              fs.writeFileSync(`${bruto}.tmp`, qr, { mode: 0o600 });
              fs.renameSync(`${bruto}.tmp`, bruto);
              logger.info({ arquivo: QR_FILE }, 'QR de vinculação atualizado');
            } catch (err) {
              logger.error({ err, arquivo: QR_FILE }, 'não gravei o QR');
            }
          });
          return;
        }
        if (pairingNumber) {
          // Pairing code mode — request code instead of showing QR.
          // UMA vez por conexão: ver pairingCodeRequested.
          if (this.pairingCodeRequested) return;
          this.pairingCodeRequested = true;
          this.sock
            .requestPairingCode(pairingNumber.replace(/\D/g, ''))
            .then((code) => {
              logger.info(
                `WhatsApp pairing code: ${code} — enter this on your phone`,
              );
            })
            .catch((err) => {
              logger.error({ err }, 'Failed to request pairing code');
            });
        } else {
          const msg =
            'WhatsApp authentication required. Set WHATSAPP_PAIRING_NUMBER in .env or run /setup.';
          logger.error(msg);
          exec(
            `osascript -e 'display notification "${msg}" with title "NanoClaw" sound name "Basso"'`,
          );
          setTimeout(() => process.exit(1), 1000);
        }
      }

      if (connection === 'close') {
        this.connected = false;
        const reason = (
          lastDisconnect?.error as { output?: { statusCode?: number } }
        )?.output?.statusCode;
        const shouldReconnect = reason !== DisconnectReason.loggedOut;
        logger.info(
          {
            reason,
            shouldReconnect,
            queuedMessages: this.outgoingQueue.length,
          },
          'Connection closed',
        );

        if (shouldReconnect) {
          logger.info('Reconnecting...');
          this.connectInternal().catch((err) => {
            logger.error({ err }, 'Failed to reconnect, retrying in 5s');
            setTimeout(() => {
              this.connectInternal().catch((err2) => {
                logger.error({ err: err2 }, 'Reconnection retry failed');
              });
            }, 5000);
          });
        } else if (this.opts.groupFolderOwner) {
          // Secondary outbound-only instance (e.g. the atendimento number):
          // a logout here must NOT kill the whole process — that would take
          // the primary number down with it. Log and stop this instance only.
          logger.warn(
            { instance: this.name },
            'Secondary WhatsApp instance logged out — re-pair via /setup. Process stays alive.',
          );
        } else {
          logger.info('Logged out. Run /setup to re-authenticate.');
          process.exit(0);
        }
      } else if (connection === 'open') {
        this.connected = true;
        this.pairingCodeRequested = false;
        logger.info('Connected to WhatsApp');

        this.sock.sendPresenceUpdate('available').catch((err) => {
          logger.warn({ err }, 'Failed to send presence update');
        });

        if (this.sock.user) {
          const phoneUser = this.sock.user.id.split(':')[0];
          const lidUser = this.sock.user.lid?.split(':')[0];
          if (lidUser && phoneUser) {
            this.lidToPhoneMap[lidUser] = `${phoneUser}@s.whatsapp.net`;
            logger.debug({ lidUser, phoneUser }, 'LID to phone mapping set');
          }
        }

        this.flushOutgoingQueue().catch((err) =>
          logger.error({ err }, 'Failed to flush outgoing queue'),
        );

        this.syncGroupMetadata().catch((err) =>
          logger.error({ err }, 'Initial group sync failed'),
        );
        if (!this.groupSyncTimerStarted) {
          this.groupSyncTimerStarted = true;
          setInterval(() => {
            this.syncGroupMetadata().catch((err) =>
              logger.error({ err }, 'Periodic group sync failed'),
            );
          }, GROUP_SYNC_INTERVAL_MS);
        }

        this.primeiroOpen.dispara();
      }
    });

    this.sock.ev.on('creds.update', saveCreds);

    this.sock.ev.on('messages.upsert', async ({ messages, type }) => {
      // ⛔ ESPELHO CRU, antes de QUALQUER filtro. Ligado por `DEBUG_JID`.
      //
      // Existe por um caso que eu não consegui diagnosticar lendo o banco e o
      // log em 06/11/2026: a Dra. Marina responde no 5479, do iPhone, e a
      // resposta não aparece em lugar nenhum. Descartei trigger
      // (`requires_trigger=0`), allowlist (arquivo inexistente, padrão `*`),
      // instância secundária (nenhuma é dona da pasta dela) e queda de conexão
      // (dez pacientes receberam normalmente no mesmo dia). No log persistido,
      // 800 mil linhas, o número dela só aparece como DESTINO de envio.
      //
      // Ou seja: ou o socket não entrega, ou entrega com uma identidade que eu
      // não procurei. Isto responde qual dos dois, em vez de eu continuar
      // adivinhando — e registra `fromMe`, `participant` e `participantAlt`,
      // que são exatamente os campos que mudaram de forma no bump do baileys
      // de 02/10 e que já esconderam o telefone do paciente antes.
      if (DEBUG_JID) {
        for (const m of messages) {
          // ⛔ `*` espelha TUDO, e existe porque filtrar por número tem um furo
          // que me custou um teste: se o remetente chega como LID, o telefone
          // não está na `key` e o filtro não casa — que é exatamente a
          // hipótese sob investigação. Filtrar pela identidade que você
          // procura só funciona se você já souber qual ela é.
          //
          // Use `*` por minutos, não por dias: ele grava a `key` de TODA
          // conversa que passar.
          const alvo = JSON.stringify(m.key || {});
          if (DEBUG_JID !== '*' && !alvo.includes(DEBUG_JID)) continue;
          logger.warn(
            {
              instancia: this.name,
              tipo: type,
              key: m.key,
              pushName: m.pushName,
              temMensagem: !!m.message,
              tipos: Object.keys(m.message || {}),
            },
            'DEBUG_JID: evento cru recebido',
          );
        }
      }

      // 🔎 MENSAGEM QUE CHEGOU E NUNCA DESCRIPTOGRAFOU.
      //
      // Os quatro caminhos abaixo descartam `!msg.message` com `continue` e
      // sem log. Em 07/11/2026 o espelho cru mostrou que isso não é raro: 604
      // ids falharam em 10h36, 342 nunca tiveram versão legível, contra 1072
      // legíveis — ~24% da entrada sumindo do mesmo jeito que a DM por LID
      // sumia. Aqui, não lá, porque a falha precede qualquer roteamento: é a
      // mesma para a pasta registrada, para a captura do SLA e para a Lara.
      //
      // Registra o lote ANTES de varrer, para que a versão legível que vem na
      // mesma entrega seja creditada como recuperação em vez de virar aviso.
      const agora = Date.now();
      for (const m of messages) {
        const id = m.key.id || '';
        if (m.message) {
          // `fromMe` cobre o eco do próprio bot E o do device linkado da
          // recepção. Nenhum dos dois serve de prova: ver `chegou`.
          this.vigia.chegou(id, agora, !m.key.fromMe);
          continue;
        }
        this.vigia.falhou(
          id,
          jidDaConversa(m.key) || m.key.remoteJid || '',
          agora,
        );
      }
      this.varreDescriptografia(agora);

      if (this.opts.groupFolderOwner) {
        // Instância outbound-only (ex.: número do atendimento). NUNCA processa
        // inbound como turno de agente / resposta. Só captura passivamente as
        // respostas individuais dos pacientes (pro resumo de confirmação de
        // consulta) e retorna. Nenhum onMessage, nenhum agente, nada ao paciente.
        //
        // A captura passiva roda SEMPRE, e primeiro: é dela que sai o SLA e a
        // confirmação de consulta, e observação não pode custar isso.
        await this.captureInboundReplies(messages);
        await this.captureSlaTimeline(messages);
        await this.captureAdReferrals(messages);
        // ⛔ GRUPO REGISTRADO TAMBÉM É GRAVADO AQUI, desde 16/11/2026.
        //
        // Até esta linha existir, o grupo dependia de UMA conta conseguir
        // decifrá-lo. Em 16/11 o dispositivo vinculado do 2111 parou de
        // receber o grupo do atendimento — a conta recebia no celular, o
        // dispositivo do bot não — e o pedido de emissão de nota chegou
        // íntegro pelo 1911, que o DESCARTAVA aqui por desenho. A clínica
        // falou, a mensagem chegou na VM, e foi jogada fora.
        //
        // Gravar não é responder: nada aqui dispara envio. Quem decide falar
        // com paciente continua sendo o host, e a trava de origem no ipc.ts
        // segue valendo. O que muda é só o grupo deixar de ter ponto único.
        await this.guardaGrupoRegistrado(messages);
        if (!this.opts.dmObservacaoFolder) return;
        // MODO OBSERVAÇÃO: as DMs passam a virar turno. O que volta ao paciente
        // é nada — a pasta está em `OBSERVACAO_FOLDERS` e o `aprova` recusa.
        await this.processaDmsEmObservacao(messages, type);
        return;
      }
      for (const msg of messages) {
        try {
          if (!msg.message) continue;
          const normalized = normalizeMessageContent(msg.message);
          if (!normalized) continue;
          const rawJid = msg.key.remoteJid;
          if (!rawJid || rawJid === 'status@broadcast') continue;

          const chatJid = await this.chatJidDeEntrada(msg);
          const timestamp = new Date(
            Number(msg.messageTimestamp) * 1000,
          ).toISOString();

          const isGroup = chatJid.endsWith('@g.us');
          this.opts.onChatMetadata(
            chatJid,
            timestamp,
            undefined,
            'whatsapp',
            isGroup,
          );

          const groups = this.opts.registeredGroups();
          if (groups[chatJid]) {
            const content = await this.conteudoDaMensagem(
              msg,
              normalized,
              chatJid,
              groups[chatJid].folder,
            );

            if (!content) continue;

            const sender = await this.senderJid(msg);
            const senderName = msg.pushName || sender.split('@')[0];

            const fromMe = msg.key.fromMe || false;
            const isBotMessage = ASSISTANT_HAS_OWN_NUMBER
              ? fromMe
              : isBotText(content) || this.wasSentByUs(msg.key.id);

            this.opts.onMessage(chatJid, {
              id: msg.key.id || '',
              chat_jid: chatJid,
              sender,
              sender_name: senderName,
              content,
              timestamp,
              is_from_me: fromMe,
              is_bot_message: isBotMessage,
            });
          }
        } catch (err) {
          logger.error(
            { err, remoteJid: msg.key?.remoteJid },
            'Error processing incoming message',
          );
        }
      }
    });
  }

  // Tripwire: TODO envio 1:1 por uma instância secundária (número do
  // atendimento) é logado e gravado em jsonl. O agente nunca deve falar com
  // paciente — se um dia falar, isso aparece aqui com o texto, pra auditoria.
  // Não bloqueia: os envios legítimos (lembrete, auto-resposta, PDF de nota)
  // passam pelo mesmo caminho.
  private auditSecondaryDm(jid: string, kind: string, preview: string): void {
    const folder = this.opts.groupFolderOwner;
    if (!folder) return;
    if (!jid.endsWith('@s.whatsapp.net')) return;
    logger.warn(
      { instance: this.name, jid, kind, preview: preview.slice(0, 200) },
      'DM enviada pelo número do atendimento (auditoria)',
    );
    try {
      this.appendGroupJsonl(folder, 'atendimento_dm_enviadas.jsonl', {
        jid,
        kind,
        preview: preview.slice(0, 500),
        timestamp: new Date().toISOString(),
      });
    } catch {
      /* auditoria nunca pode derrubar o envio */
    }
  }

  // Linha do tempo das conversas 1:1 do número do atendimento, pros dois lados
  // (paciente e quem responde do número). Serve pro monitor de tempo de resposta
  // (SLA). Append-only, NUNCA responde nada, NUNCA aciona o agente.
  // Arquivo separado do lembrete_respostas.jsonl de propósito: aquele é lido
  // pelo pipeline de confirmação e só pode conter mensagens de paciente.
  /**
   * As DMs de paciente deste número viram turno de agente, em observação.
   *
   * Registra o chat na MESMA pasta do grupo de teste (uma vez, por chat) e
   * entrega ao
   * `onMessage`, que é o caminho normal. Daí para frente nada é especial: o
   * executor classifica, a guarda inspeciona, e a resposta vai para o destino
   * da revisão em vez do paciente.
   *
   * ⚠️ Ignora `fromMe`. Nessas DMs quem mais escreve é a SECRETÁRIA, e tratar a
   * resposta dela como turno do paciente faria a Lara classificar a própria
   * clínica — e, pior, o eco `fromMe` é o que mede o SLA, então ele chega aqui
   * de todo jeito. Só mensagem do paciente vira turno.
   *
   * ⛔ Só DM. Grupo que apareça neste número não é conversa de paciente.
   */
  /**
   * O TEXTO que o agente vai ler, venha ele de onde vier.
   *
   * ⚠️ Nasceu em 22/10/2026 porque havia DUAS cópias disto, e a segunda era
   * pobre. O laço de observação (`processaDmsEmObservacao`, criado em
   * 19/10/2026) copiou só a extração de legenda e deixou para trás o ramo do
   * ÁUDIO e o do PDF, que viviam vinte linhas acima — reintroduzindo, num
   * caminho novo, exatamente o defeito que o comentário do áudio descreve como
   * consertado em 04/10: "quem mandava áudio nunca era respondido".
   *
   * O sintoma apareceu no primeiro dia de observação: uma paciente mandou
   * áudio às 20:48 e a Lara não viu nada, enquanto o log de SLA registrava
   * `[áudio]`. Copiar o ramo para o segundo laço seria fazer a terceira cópia;
   * o conserto é os dois chamarem isto.
   *
   * `folder` é onde os arquivos ficam: o `.ogg` e o PDF PERMANECEM em disco,
   * porque são a fonte para o humano conferir a transcrição no escalonamento.
   */
  private async conteudoDaMensagem(
    msg: import('@whiskeysockets/baileys').WAMessage,
    normalized: NonNullable<ReturnType<typeof normalizeMessageContent>>,
    chatJid: string,
    folder: string,
  ): Promise<string> {
    let content =
      normalized.conversation ||
      normalized.extendedTextMessage?.text ||
      normalized.imageMessage?.caption ||
      normalized.videoMessage?.caption ||
      '';

    // Áudio: baixa, transcreve localmente e entrega o texto ao agente.
    // Antes de 04/10/2026 isto era descartado em silêncio (content ficava
    // vazio e o `continue` abaixo engolia a mensagem), então quem mandava
    // áudio nunca era respondido.
    //
    // Qualquer falha ou transcrição incerta cai no marcador, e o FAQ
    // (F00d) manda pedir por escrito: agir sobre palpite é pior que
    // admitir que não entendeu.
    if (!content && normalized.audioMessage) {
      const seg = normalized.audioMessage.seconds || 0;
      content = marcadorDeAudio(seg);
      try {
        const buffer = await downloadMediaMessage(msg, 'buffer', {});
        const groupDir = path.join(GROUPS_DIR, folder);
        const audioDir = path.join(groupDir, 'audios');
        fs.mkdirSync(audioDir, { recursive: true });
        // O arquivo FICA no disco: é a fonte para o humano conferir a
        // transcrição no escalonamento.
        const nome = `${msg.key.id || Date.now()}.ogg`;
        const filePath = path.join(audioDir, nome);
        fs.writeFileSync(filePath, buffer as Buffer);
        const t = await transcreveAudio(filePath);
        content = textoParaAgente(t, seg);
      } catch (err) {
        logger.warn(
          { err, jid: chatJid },
          'Failed to download audio, keeping marker',
        );
      }
    }

    if (normalized.documentMessage?.mimetype === 'application/pdf') {
      try {
        const buffer = await downloadMediaMessage(msg, 'buffer', {});
        const groupDir = path.join(GROUPS_DIR, folder);
        const attachDir = path.join(groupDir, 'attachments');
        fs.mkdirSync(attachDir, { recursive: true });
        const filename = path.basename(
          normalized.documentMessage.fileName || `doc-${Date.now()}.pdf`,
        );
        const filePath = path.join(attachDir, filename);
        fs.writeFileSync(filePath, buffer as Buffer);
        const sizeKB = Math.round((buffer as Buffer).length / 1024);
        const pdfRef = `[PDF: attachments/${filename} (${sizeKB}KB)]\nUse: pdf-reader extract attachments/${filename}`;
        const caption = normalized.documentMessage.caption || '';
        content = caption ? `${caption}\n\n${pdfRef}` : pdfRef;
        logger.info({ jid: chatJid, filename }, 'Downloaded PDF attachment');
      } catch (err) {
        logger.warn({ err, jid: chatJid }, 'Failed to download PDF attachment');
      }
    }
    return content;
  }

  /**
   * Quem já conversou com este número, em chaves de telefone.
   *
   * ⚠️ Montado UMA vez a partir do `atendimento_sla.jsonl` (3,4 MB) e mantido
   * em memória: ler o arquivo a cada mensagem seria I/O síncrono no loop de
   * eventos que atende todas as conversas. Cada mensagem nova entra no
   * conjunto depois de avaliada, então contato que escreveu há cinco minutos
   * não volta a parecer novo.
   */
  private jaConversaram: Set<string> | null = null;
  private conhecidos: { chaves: Set<string>; mtime: number } | null = null;

  private carregaJaConversaram(folder: string): Set<string> {
    if (this.jaConversaram) return this.jaConversaram;
    const set = new Set<string>();
    try {
      const p = path.join(GROUPS_DIR, folder, 'atendimento_sla.jsonl');
      for (const linha of fs.readFileSync(p, 'utf-8').split('\n')) {
        if (!linha.trim()) continue;
        try {
          const l = JSON.parse(linha) as LinhaSla;
          const k = chaveTelefone((l.phone || l.jid || '').split('@')[0] || '');
          if (k) set.add(k);
        } catch {
          /* linha corrompida não derruba a carga */
        }
      }
    } catch (err) {
      logger.warn({ err }, 'contato-novo: não li o SLA');
    }
    logger.info({ n: set.size }, 'contato-novo: histórico carregado');
    this.jaConversaram = set;
    return set;
  }

  /**
   * ⛔ RECARREGA PELO mtime. O retrato é gerado por cron diário; sem releitura
   * o processo ficaria semanas com a foto do dia em que subiu, e todo paciente
   * novo da clínica apareceria como desconhecido para sempre.
   */
  private carregaConhecidos(folder: string): Set<string> {
    const p = path.join(GROUPS_DIR, folder, 'pacientes_conhecidos.json');
    try {
      const m = fs.statSync(p).mtimeMs;
      if (this.conhecidos && this.conhecidos.mtime === m) {
        return this.conhecidos.chaves;
      }
      const lista = JSON.parse(fs.readFileSync(p, 'utf-8')) as string[];
      this.conhecidos = { chaves: new Set(lista), mtime: m };
      logger.info({ n: lista.length }, 'contato-novo: retrato recarregado');
      return this.conhecidos.chaves;
    } catch (err) {
      // ⛔ Sem retrato, `avaliaContato` devolve `sem-retrato` e NINGUÉM é
      // novo. Falhar fechado: o custo é a Lara calar, não falar com a base.
      logger.warn({ err }, 'contato-novo: sem retrato de pacientes');
      return new Set();
    }
  }

  private async processaDmsEmObservacao(
    messages: import('@whiskeysockets/baileys').WAMessage[],
    tipo?: string,
  ): Promise<void> {
    const folder = this.opts.dmObservacaoFolder;
    if (!folder) return;
    // ⛔ A TRAVA DE HORÁRIO MORA AQUI, e não no laço de mensagens.
    //
    // Eu a tinha posto em `expedienteSegura` (index.ts), que governa o laço —
    // e a DM observada NÃO passa por lá: ela vira turno por este caminho, no
    // canal. Resultado, visto pelo Thiago 15 minutos depois de ligar: a Lara
    // respondendo às 11h55, dentro do expediente, quando a decisão dele foi
    // "dentro do expediente quem atende é gente".
    //
    // Nada chegou a paciente — a retenção é outra camada e segurou — mas o
    // grupo de revisão encheu de resposta que não deveria existir.
    // ⚠️ A MESMA trava da porta do `index.ts`, e tem de ser a mesma função:
    // trancar só uma porta já aconteceu aqui (10/12/2026, a Lara respondendo
    // às 11h55 com a trava posta só no laço). `lara-so-de-noite.test.ts` cobra
    // que as duas consultem `janelaDaLara`.
    if (wantsSoForaDoExpediente(folder) && !janelaDaLara()) return;
    // ⛔ SÓ mensagem NOVA. "Só queria para mensagens novas, tanto de pacientes
    // antigos quanto de novos" (Thiago, 19/10/2026).
    //
    // Duas portas, e as duas precisavam fechar:
    //
    // 1. `type`: o baileys manda 'notify' para o que chega ao vivo e 'append'
    //    para sincronização de histórico. Numa reconexão — que acontece — o
    //    histórico entraria como se fosse novo, e a Lara classificaria conversa
    //    de semanas atrás.
    // 2. O PISO de tempo: mesmo em 'notify', o baileys entrega o que ficou
    //    offline enquanto o processo estava fora. O piso é o instante em que
    //    esta instância subiu.
    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        const quando = Number(msg.messageTimestamp) * 1000;
        const rawJid = msg.key.remoteJid;
        if (
          !aceitaDmDeObservacao({
            tipo,
            fromMe: !!msg.key.fromMe,
            rawJid,
            timestampMs: quando,
            piso: this.inicioDaObservacao,
          })
        ) {
          continue;
        }
        // `aceitaDmDeObservacao` já recusou rawJid vazio; o if abaixo é para o
        // TypeScript, que não enxerga isso através da função.
        if (!rawJid) continue;
        const normalized = normalizeMessageContent(msg.message);
        if (!normalized) continue;
        // ⚠️ Também aqui: este é o caminho da DM de paciente na semana de
        // observação, e é o que alimenta a Lara. Sem resolver o LID, a
        // conversa chega com identidade que não casa com nenhuma pasta.
        const chatJid = await this.chatJidDeEntrada(msg);

        // ⛔ A CAPTURA É SINALIZADA AQUI, ANTES de qualquer trava. Capturar
        // e abrir turno são coisas diferentes: o gate abaixo suprime o turno,
        // nunca a captura. Ver `registraCaptura` no tipo das opções.
        this.opts.registraCaptura?.(chatJid);

        // ⛔ A LARA SÓ FALA COM CONTATO NOVO (Thiago, 12/12/2026). Ver
        // `src/contato-novo.ts` para o porquê e para a armadilha da ordem.
        const dono = this.opts.groupFolderOwner || folder;
        const veredito = avaliaContato(
          chatJid,
          [], // o histórico vem do conjunto em memória, não de reler o SLA
          msg.key.id || '',
          this.carregaConhecidos(dono),
        );
        const chave = chaveTelefone(chatJid.split('@')[0] || '');
        const conhecidosSla = this.carregaJaConversaram(dono);
        const jaFalou = !!chave && conhecidosSla.has(chave);
        if (chave) conhecidosSla.add(chave);
        /**
         * ⛔ EM OBSERVAÇÃO O GATE AFROUXA, de propósito (Thiago, 21/12/2026).
         *
         * O gate de contato novo (12/12) protege de verdade: paciente conhecido
         * está no meio de uma conversa que a recepção já atendia, e a Lara
         * responderia sem contexto. Mas ele tem um efeito que só apareceu
         * medindo: o catálogo de quem VOLTA — `cancelar_consulta`,
         * `remarcar_consulta`, `nota_fiscal_pf`, `retorno_incluso` — nunca é
         * exercitado, porque o gate exclui exatamente essa gente.
         *
         * Medido: `nota_fiscal_pf` disparou 2 vezes na fila inteira, as duas
         * ANTES do gate; depois dele, em 21 decisões, zero. Ou seja, a trava que
         * protege também impede a própria confiança de chegar — e o Thiago disse
         * que o gate é TEMPORÁRIO, "até eu confiar nela".
         *
         * ⚠️ Em observação nada chega ao paciente: `aprova` recusa, e o `ok` só
         * grava veredito. Então deixar passar aqui aumenta o MATERIAL a julgar
         * sem aumentar risco nenhum — o risco está no envio, e o envio continua
         * travado. Fora de observação o gate volta a barrar.
         */
        const soPropoe = emObservacao(dono, chatJid);
        if ((!veredito.novo || jaFalou) && !soPropoe) {
          const motivo = jaFalou ? 'ja-conversou' : veredito.motivo;
          logger.info(
            { jid: chatJid, motivo },
            'contato-novo: NÃO é novo — a Lara não abre turno',
          );
          const d = destinoDaRevisao();
          void this.sendMessage(
            d.jid,
            `🔕 *${chatJid.split('@')[0]}* escreveu fora do expediente e ` +
              `NÃO é contato novo (${motivo}).\n` +
              `A Lara não respondeu. Mandaria a mensagem padrão de ` +
              `indisponibilidade.`,
            'alerta',
          ).catch(() => undefined);
          continue;
        }
        if ((!veredito.novo || jaFalou) && soPropoe) {
          logger.info(
            {
              jid: chatJid,
              motivo: jaFalou ? 'ja-conversou' : veredito.motivo,
            },
            'contato-novo: conhecido, mas em observação a Lara propõe mesmo assim',
          );
        }

        // ⚠️ A MESMA extração do caminho normal. Até 22/10/2026 aqui havia uma
        // cópia pobre — só texto e legenda —, e áudio e PDF morriam no
        // `continue` abaixo, sem log. Ver `conteudoDaMensagem`.
        const content = await this.conteudoDaMensagem(
          msg,
          normalized,
          chatJid,
          folder,
        );
        if (!content.trim()) continue;
        const timestamp = new Date(
          Number(msg.messageTimestamp) * 1000,
        ).toISOString();
        this.opts.onChatMetadata(
          chatJid,
          timestamp,
          undefined,
          'whatsapp',
          false,
        );
        if (!this.opts.registeredGroups()[chatJid]) {
          // O cursor do chat começa 1ms ANTES desta mensagem: sem isso, a
          // primeira rodada varreria tudo que já estiver gravado do chat,
          // porque `getOrRecoverCursor` devolve '' para chat desconhecido.
          this.opts.registraDmEmObservacao?.(
            chatJid,
            folder,
            new Date(quando - 1).toISOString(),
          );
          logger.info(
            { chatJid, folder },
            'observação: DM de paciente registrada para leitura',
          );
        }
        const daClinica = !!msg.key.fromMe;
        this.opts.onMessage(chatJid, {
          chat_jid: chatJid,
          // Quem falou. Com `fromMe`, é a clínica (secretária) — e o nome vem
          // do `pushName` para o prompt mostrar de quem é a fala, em vez de
          // atribuir tudo ao paciente.
          sender: daClinica ? 'clinica' : chatJid,
          sender_name: daClinica
            ? msg.pushName || 'Atendimento'
            : msg.pushName || chatJid.split('@')[0],
          content,
          timestamp,
          is_from_me: daClinica,
          // ⚠️ NÃO é mensagem de bot: a secretária é humana, e marcar como bot
          // seria mentir para esconder o gatilho. Quem segura o gatilho é o
          // host, que ignora lote só de `is_from_me` em DM observada.
          is_bot_message: false,
          id: msg.key.id || `${Date.now()}`,
        } as never);
      } catch (err) {
        logger.warn({ err }, 'observação: falhou ao processar DM');
      }
    }
  }

  /**
   * De qual anuncio/link veio a conversa. Ver `src/ctwa.ts` para o porque.
   *
   * Grava `ad_referrals.jsonl` na pasta do grupo dono — uma linha por chegada
   * COM atribuicao. O arquivo e esparso de proposito: nao e log de mensagem, e
   * tabela de origem.
   *
   * ⛔ NAO USA `appendGroupJsonl`, e isto e deliberado. Aquele caminho chama
   * `rotateJsonl`, que PODA pela politica de `rotacao-jsonl.ts` — e um arquivo
   * sem entrada propria cai no padrao de 48 HORAS. Atribuicao
   * existe para comparar coorte ao longo de meses; passar por lá hoje seria
   * inofensivo só por coincidência (o arquivo nunca chegaria aos 4 MB que
   * disparam a checagem), e no dia em que chegasse apagaria calado justamente
   * o histórico que é o produto. Cresce sem teto por decisão: uma linha tem
   * ~300 bytes, então cem cliques por dia são ~11 MB por ano.
   *
   * ⚠️ NUNCA responde, NUNCA aciona o agente, NUNCA fala com paciente. É log.
   */
  private async captureAdReferrals(
    messages: import('@whiskeysockets/baileys').WAMessage[],
  ): Promise<void> {
    const folder = this.opts.groupFolderOwner;
    if (!folder) return;
    for (const msg of messages) {
      try {
        // Só quem CHEGA tem origem. O eco da própria clínica não tem anúncio.
        if (msg.key.fromMe) continue;
        const rawJid = msg.key.remoteJid;
        if (!rawJid || rawJid === 'status@broadcast') continue;
        const chatJid = await this.chatJidDeEntrada(msg);
        if (!chatJid.endsWith('@s.whatsapp.net')) continue; // só individual
        const ref = referralDeMensagem(msg, chatJid);
        if (!ref) continue;
        // ⛔ Dedup por `key.id`, mesmo motivo do SLA: o `messages.upsert`
        // reentrega a mesma mensagem (medido: 8 a 12 vezes), e referral
        // gravado duas vezes conta o anúncio duas vezes.
        if (!ref.id || !this.novoNoReferral(ref.id)) continue;
        if (!temAlgumSinal(ref)) {
          // Chegou `contextInfo` e veio SEM atribuição. Não é linha de tabela,
          // mas é a PROVA DE VIDA de que o campo é lido — distingue "ninguém
          // clicou em anúncio" de "o baileys não popula nada", que é o modo de
          // falha em que a captura nasce inerte.
          //
          // ⛔ `info`, E SÓ A PRIMEIRA VEZ. Nasceu `debug` em 10/12/2026 e isso
          // era inútil: `LOG_LEVEL` está comentado no `.env` e o limiar de
          // `logger.ts` é `info`, então a linha de diagnóstico nunca sairia em
          // produção — o próprio instrumento que eu escrevi para provar que a
          // captura funciona nasceria inerte, a mesma pegadinha do `DEBUG_JID`
          // e do `FORA_DO_EXPEDIENTE_FOLDERS`.
          //
          // ⚠️ Uma vez por processo porque `contextInfo` vem em TODA resposta
          // citada, que é comum: logar sempre encheria o log de ruído e a
          // informação é binária (o campo chega, ou não chega).
          this.ctwaSemSinal += 1;
          if (this.ctwaSemSinal === 1) {
            logger.info(
              { portador: ref.portador },
              'ctwa: contextInfo chega e é lido, mas sem campo de atribuição ' +
                '(prova de vida; silencioso daqui em diante)',
            );
          }
          continue;
        }
        this.appendReferralJsonl(folder, ref);
        logger.info(
          {
            jid: chatJid,
            source_type: ref.source_type,
            source_id: ref.source_id,
            entry_source: ref.entry_source,
            utm_source: ref.utm_source,
          },
          'ctwa: origem capturada',
        );
      } catch (err) {
        logger.warn({ err }, 'captureAdReferrals: falhou para uma mensagem');
      }
    }
  }

  /**
   * Quantas vezes chegou `contextInfo` sem atribuição. Só o primeiro vira log.
   * É o que separa "ninguém clicou em anúncio" de "a captura está morta".
   */
  private ctwaSemSinal = 0;

  /** Ids já gravados como referral. Mesmo raciocínio de teto do `slaIds`. */
  private referralIds = new Set<string>();
  private static readonly REFERRAL_IDS_MAX = 2000;

  private novoNoReferral(id: string): boolean {
    return primeiraVez(this.referralIds, id, WhatsAppChannel.REFERRAL_IDS_MAX);
  }

  /** Append puro, sem rotação. Ver o ⛔ em `captureAdReferrals`. */
  private appendReferralJsonl(folder: string, ref: ReferralDeAnuncio): void {
    const dir = path.join(GROUPS_DIR, folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(
      path.join(dir, 'ad_referrals.jsonl'),
      JSON.stringify(ref) + '\n',
    );
  }

  private async captureSlaTimeline(
    messages: import('@whiskeysockets/baileys').WAMessage[],
  ): Promise<void> {
    const folder = this.opts.groupFolderOwner;
    if (!folder) return;
    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        const rawJid = msg.key.remoteJid;
        if (!rawJid || rawJid === 'status@broadcast') continue;
        const chatJid = await this.chatJidDeEntrada(msg);
        if (!chatJid.endsWith('@s.whatsapp.net')) continue; // só individual
        const normalized = normalizeMessageContent(msg.message);
        if (!normalized) continue;
        const text =
          normalized.conversation ||
          normalized.extendedTextMessage?.text ||
          normalized.imageMessage?.caption ||
          normalized.videoMessage?.caption ||
          '';
        // Mídia sem legenda também é demanda (foto de exame) e também é resposta
        // (áudio da atendente) — registra um marcador em vez de descartar.
        const kind = normalized.imageMessage
          ? '[imagem]'
          : normalized.audioMessage
            ? '[áudio]'
            : normalized.videoMessage
              ? '[vídeo]'
              : normalized.documentMessage
                ? '[documento]'
                : normalized.stickerMessage
                  ? '[sticker]'
                  : '';
        const body = text.trim() || kind;
        if (!body) continue;
        // ⛔ A mesma mensagem chega mais de uma vez do `messages.upsert`, e com
        // `messageTimestamp` que pode diferir em 1s entre as entregas — então o
        // id é o único discriminador confiável. Ver `novoNoSla`.
        if (!msg.key.id || !this.novoNoSla(msg.key.id)) continue;
        const entry = {
          id: msg.key.id,
          jid: chatJid,
          phone: chatJid.split('@')[0],
          direction: msg.key.fromMe ? 'out' : 'in',
          text: body,
          push_name: msg.pushName || '',
          timestamp: new Date(
            Number(msg.messageTimestamp) * 1000,
          ).toISOString(),
        };
        this.appendGroupJsonl(folder, 'atendimento_sla.jsonl', entry);
      } catch (err) {
        logger.warn({ err }, 'captureSlaTimeline: failed for a message');
      }
    }
  }

  /**
   * Ids já gravados no log de SLA, para não gravar a mesma mensagem duas vezes.
   *
   * ⛔ Medido no log da VM em 23/10/2026: 55 de 3565 eventos (1,5%) estavam
   * duplicados, sempre em exatamente duas cópias, e 50 delas com `timestamp`
   * diferindo em 1 segundo. O `messages.upsert` entrega a mesma mensagem mais de
   * uma vez, e `captureSlaTimeline` gravava sem perguntar.
   *
   * ⚠️ Dedup por `key.id`, e NÃO filtro por `type`. O laço de observação
   * descarta `append` de propósito (histórico não pode virar turno), mas aqui a
   * captura é passiva: o que chegou enquanto o processo estava fora É evento de
   * SLA e deve entrar. O que não deve é a segunda cópia do mesmo id.
   *
   * O teto é o mesmo raciocínio do `SENT_IDS_MAX`: a duplicata chega no mesmo
   * segundo, então memória curta basta, e o processo fica meses de pé.
   */
  private slaIds = new Set<string>();
  private static readonly SLA_IDS_MAX = 2000;

  /** Primeira vez que este id aparece no SLA? Ver `janela-de-ids.ts`. */
  private novoNoSla(id: string): boolean {
    return primeiraVez(this.slaIds, id, WhatsAppChannel.SLA_IDS_MAX);
  }

  // Teto do registro de ids: a classificação do echo acontece em segundos, e
  // só a marca invisível importa depois disso. 500 cobre qualquer rajada sem
  // o Set crescer para sempre no processo, que fica meses de pé.
  private static readonly SENT_IDS_MAX = 500;

  private rememberSentId(id?: string | null): void {
    if (!id) return;
    if (this.sentIds.size >= WhatsAppChannel.SENT_IDS_MAX) {
      // Set preserva ordem de inserção: o primeiro do iterador é o mais antigo.
      this.sentIds.delete(this.sentIds.values().next().value as string);
    }
    this.sentIds.add(id);
  }

  /**
   * Grava mensagens de GRUPO REGISTRADO vistas por uma instância
   * outbound-only (o número do atendimento).
   *
   * ⛔ SÓ GRUPO, NUNCA DM. É a linha que mantém de pé a regra mais importante
   * deste sistema: o agente não fala com paciente. DM continua passando só
   * pela captura passiva, que não vira turno. Trocar o `@g.us` por qualquer
   * coisa mais permissiva reabre esse caminho.
   *
   * ⚠️ `is_bot_message` NÃO pode sair de `fromMe` aqui, e esta é a sutileza
   * que tornaria a correção inútil em silêncio. Nesta instância, `fromMe` é
   * verdadeiro tanto para o que o pipeline publica quanto para o que uma
   * PESSOA digita no celular da clínica. Marcar os dois como bot faria o
   * `getNewMessages` (que filtra `is_bot_message = 0`) descartar justamente o
   * "@Andy emitir as notas" que motivou esta mudança: a mensagem apareceria
   * no banco e nunca viraria turno. Por isso a detecção é por conteúdo e por
   * id enviado por nós, que distingue os dois casos de verdade.
   *
   * Duplicata é esperada e inofensiva: as duas instâncias podem ver a mesma
   * mensagem, o `INSERT OR REPLACE` é por `(id, chat_jid)`, e o loop já
   * deduplica por `id` (`primeiraVez`), porque o baileys reentrega de 8 a 12
   * vezes mesmo com uma instância só.
   */
  private async guardaGrupoRegistrado(
    messages: import('@whiskeysockets/baileys').WAMessage[],
  ): Promise<void> {
    const groups = this.opts.registeredGroups();
    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        const normalized = normalizeMessageContent(msg.message);
        if (!normalized) continue;
        const rawJid = msg.key.remoteJid;
        if (!rawJid || rawJid === 'status@broadcast') continue;

        const chatJid = await this.chatJidDeEntrada(msg);
        const registrado = groups[chatJid];
        if (!guardaNaSecundaria({ chatJid, registrado: !!registrado }))
          continue;

        const timestamp = new Date(
          Number(msg.messageTimestamp) * 1000,
        ).toISOString();
        this.opts.onChatMetadata(
          chatJid,
          timestamp,
          undefined,
          'whatsapp',
          true,
        );

        const content = await this.conteudoDaMensagem(
          msg,
          normalized,
          chatJid,
          registrado.folder,
        );
        if (!content) continue;

        const sender = await this.senderJid(msg);
        this.opts.onMessage(chatJid, {
          id: msg.key.id || '',
          chat_jid: chatJid,
          sender,
          sender_name: msg.pushName || sender.split('@')[0],
          content,
          timestamp,
          is_from_me: msg.key.fromMe || false,
          is_bot_message: marcaDeBotNaSecundaria({
            content,
            enviadoPorNos: this.wasSentByUs(msg.key.id),
          }),
        });
      } catch (err) {
        logger.error(
          { err, remoteJid: msg.key?.remoteJid, instancia: this.name },
          'erro ao gravar mensagem de grupo registrado (instância secundária)',
        );
      }
    }
  }

  private wasSentByUs(id?: string | null): boolean {
    return !!id && this.sentIds.has(id);
  }

  // Registra o id de cada mensagem que O BOT enviou por esta instância. O
  // monitor de SLA faz a diferença de conjuntos depois (minutos depois), então
  // não há corrida com o echo do messages.upsert.
  private recordBotSentId(jid: string, id?: string | null): void {
    const folder = this.opts.groupFolderOwner;
    if (!folder || !id) return;
    try {
      this.appendGroupJsonl(folder, 'atendimento_bot_sent.jsonl', {
        id,
        jid,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      logger.warn({ err, jid, id }, 'recordBotSentId failed');
    }
  }

  private appendGroupJsonl(folder: string, file: string, entry: unknown): void {
    const dir = path.join(GROUPS_DIR, folder);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, file);
    fs.appendFileSync(target, JSON.stringify(entry) + '\n');
    this.rotateJsonl(target, file);
  }

  // Rotação dos jsonl é feita AQUI, no host, e NUNCA dentro do container: o
  // container roda como `node` (uid 1000) e o processo do host roda com outro
  // usuário. Se o container reescrevesse o arquivo, o dono mudaria e o append
  // do host passaria a falhar — a captura morreria calada.
  private rotateJsonl(target: string, file: string): void {
    const counter = (this.jsonlAppends[file] =
      (this.jsonlAppends[file] ?? 0) + 1);
    if (counter % JSONL_ROTATE_CHECK_EVERY !== 0) return;
    const politica = politicaDeRotacao(file);
    try {
      if (fs.statSync(target).size < politica.tetoBytes) return;
      const cutoff = Date.now() - politica.retencaoMs;
      const kept = fs
        .readFileSync(target, 'utf-8')
        .split('\n')
        .filter((line) => {
          if (!line.trim()) return false;
          try {
            const ts = Date.parse(
              (JSON.parse(line) as { timestamp?: string }).timestamp || '',
            );
            return Number.isNaN(ts) ? false : ts >= cutoff;
          } catch {
            return false;
          }
        });
      // Reescreve NO LUGAR (não renomeia) pra preservar dono e permissões.
      fs.writeFileSync(target, kept.length ? kept.join('\n') + '\n' : '');
      logger.info({ file, kept: kept.length }, 'Rotated capture jsonl');
    } catch (err) {
      logger.warn({ err, file }, 'rotateJsonl failed (ignorado)');
    }
  }

  // Captura passiva de respostas de pacientes na instância outbound-only.
  // Grava {jid, phone, text, timestamp} em append no jsonl do grupo dono, pra o
  // pipeline de confirmação de consulta correlacionar depois. NUNCA responde,
  // NUNCA aciona o agente — é só um log.
  private async captureInboundReplies(
    messages: import('@whiskeysockets/baileys').WAMessage[],
  ): Promise<void> {
    const folder = this.opts.groupFolderOwner;
    if (!folder) return;
    for (const msg of messages) {
      try {
        if (msg.key.fromMe) continue;
        if (!msg.message) continue;
        const rawJid = msg.key.remoteJid;
        if (!rawJid || rawJid === 'status@broadcast') continue;
        const chatJid = await this.chatJidDeEntrada(msg);
        if (!chatJid.endsWith('@s.whatsapp.net')) continue; // só individual
        const normalized = normalizeMessageContent(msg.message);
        const text =
          normalized?.conversation ||
          normalized?.extendedTextMessage?.text ||
          '';
        if (!text.trim()) continue;
        const entry = {
          jid: chatJid,
          phone: chatJid.split('@')[0],
          text: text.trim(),
          timestamp: new Date(
            Number(msg.messageTimestamp) * 1000,
          ).toISOString(),
        };
        const dir = path.join(GROUPS_DIR, folder);
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(
          path.join(dir, 'lembrete_respostas.jsonl'),
          JSON.stringify(entry) + '\n',
        );
      } catch (err) {
        logger.warn({ err }, 'captureInboundReplies: failed for a message');
      }
    }
  }

  async sendImage(
    jid: string,
    imagePath: string,
    caption?: string,
    origem?: string,
  ): Promise<void> {
    if (!this.podeSair(jid, 'imagem', origem)) return;
    const fs = await import('fs');
    if (!fs.existsSync(imagePath)) {
      logger.warn({ jid, imagePath }, 'sendImage: file not found');
      return;
    }
    const image = fs.readFileSync(imagePath);
    const msg = {
      image,
      caption: caption || '',
    } as import('@whiskeysockets/baileys').AnyMessageContent;
    if (!this.connected) {
      logger.warn({ jid, imagePath }, 'WA disconnected, image not sent');
      return;
    }
    try {
      const sent = await this.sock.sendMessage(jid, msg);
      this.rememberSentId(sent?.key?.id);
      this.recordBotSentId(jid, sent?.key?.id);
      this.auditSecondaryDm(jid, 'image', caption || imagePath);
      logger.info({ jid, imagePath }, 'Image sent');
    } catch (err) {
      logger.warn({ jid, imagePath, err }, 'Failed to send image');
    }
  }

  // Resolve o JID canônico do destinatário via onWhatsApp. Corrige mismatch de
  // endereçamento (9º dígito BR, contato LID-primário) que faz o Baileys aceitar
  // o envio e descartá-lo silenciosamente. ESTRITAMENTE ADITIVO: qualquer erro,
  // timeout ou número não-registrado → devolve o jid original (comportamento de
  // antes), pra nunca regredir os envios que já funcionam.
  /**
   * O JID real deste número, ou `null` se o WhatsApp disser que ele NÃO existe.
   *
   * ⛔ ANTES DE 11/12/2026 ISTO MANDAVA ASSIM MESMO. Quando `onWhatsApp`
   * respondia que o número não existe, a função registrava um WARN e devolvia
   * o jid original — o socket aceitava, o log dizia "sent", e ninguém recebia.
   * É o modo de falha mais caro do sistema porque é INVISÍVEL: não há erro,
   * não há bounce, e a clínica só descobre quando o paciente reclama que não
   * foi avisado.
   *
   * O caso que motivou: cadastro com telefone de 8 dígitos, sem o 9º. O
   * resolver existe justamente para consertar isso — e consertava, quando o
   * número existia. Quando não existia, mandava para o vazio.
   *
   * ⚠️ FALHA DE REDE NÃO BLOQUEIA, e esta distinção é o coração do conserto.
   * Um "não existe" é resposta DEFINITIVA e vira recusa. Uma exceção, ou
   * resposta vazia, é DESCONHECIDO: aí segue com o jid original, como antes.
   * Recusar no desconhecido trocaria uma falha invisível por outra — pipelines
   * inteiros parariam num soluço de rede, e isso sim ninguém veria.
   *
   * ⛔ NÃO ADIVINHA O 9º DÍGITO, e nunca deve. Quem sabe se o número tem 9 é o
   * WhatsApp, não a gente: inventar o dígito produz um número válido que
   * pertence a OUTRA PESSOA. Perguntar é a única forma correta.
   */
  private async resolveWaJid(jid: string): Promise<string | null> {
    if (!jid.endsWith('@s.whatsapp.net')) return jid;
    try {
      const number = jid.slice(0, -'@s.whatsapp.net'.length);
      const results = await this.sock.onWhatsApp(number);
      const res = results?.[0];
      if (res?.exists && res.jid) {
        if (res.jid !== jid) {
          logger.info({ original: jid, resolved: res.jid }, 'Resolved WA JID');
        }
        return res.jid;
      }
      if (results && results.length > 0) {
        // Resposta definitiva: este número não tem WhatsApp.
        logger.error(
          { jid },
          'ENVIO RECUSADO: número não tem WhatsApp (onWhatsApp disse exists=false)',
        );
        return null;
      }
      // Sem resposta: desconhecido, não é "não existe".
      logger.warn({ jid }, 'onWhatsApp não respondeu, usando o jid original');
      return jid;
    } catch (err) {
      logger.warn({ jid, err }, 'onWhatsApp resolution failed, using original');
      return jid;
    }
  }

  async sendDocument(
    jid: string,
    filePath: string,
    fileName?: string,
    caption?: string,
    origem?: string,
  ): Promise<void> {
    if (!this.podeSair(jid, 'documento', origem)) return;
    const fs = await import('fs');
    const path = await import('path');
    if (!fs.existsSync(filePath)) {
      logger.warn({ jid, filePath }, 'sendDocument: file not found');
      return;
    }
    const name = fileName || path.basename(filePath);
    const ext = path.extname(name).toLowerCase();
    const mimetype =
      ext === '.pdf' ? 'application/pdf' : 'application/octet-stream';
    const msg = {
      document: fs.readFileSync(filePath),
      mimetype,
      fileName: name,
      caption: caption || '',
    } as import('@whiskeysockets/baileys').AnyMessageContent;
    if (!this.connected) {
      logger.warn({ jid, filePath }, 'WA disconnected, document not sent');
      return;
    }
    const target = await this.resolveWaJid(jid);
    if (!target) return; // número sem WhatsApp — ver `resolveWaJid`
    try {
      const sent = await this.sock.sendMessage(target, msg);
      this.rememberSentId(sent?.key?.id);
      this.recordBotSentId(target, sent?.key?.id);
      this.auditSecondaryDm(target, 'document', caption || name);
      logger.info({ jid, target, filePath }, 'Document sent');
    } catch (err) {
      logger.warn({ jid, target, filePath, err }, 'Failed to send document');
    }
  }

  /**
   * ⛔ Ponto ÚNICO de egresso. Nada sai para um jid sem passar por aqui.
   *
   * Existe por causa de um incidente em produção (20/10/2026): com a observação
   * ligada, 13 mensagens "Só um instante." chegaram a 5 pacientes reais. A
   * política estava num PONTO do fluxo (`index.ts`) e os egressos estavam
   * espalhados antes e depois dele — e três enumerações minhas dos caminhos
   * deram três resultados diferentes.
   *
   * ⚠️ `sendImage`, `sendDocument` e o flush da fila chamavam
   * `sock.sendMessage` DIRETO, sem passar pelo `sendMessage` deste canal. Então
   * travar só o `sendMessage` deixaria imagem, PDF e texto atrasado abertos —
   * foi o achado que derrubou o primeiro desenho.
   */
  /**
   * O conteúdo de texto que vai ao socket, com a geração de preview DESLIGADA.
   *
   * ⛔ `linkPreview` é propriedade do CONTEÚDO, não das opções. Em
   * `generateWAMessageContent`: `let urlInfo = message.linkPreview`, e a
   * geração só roda quando ele é `undefined`. Passar como terceiro argumento do
   * `sendMessage` não teria efeito nenhum — foi o meu primeiro palpite e estava
   * errado.
   *
   * Sem isto o baileys tenta gerar preview para TODO texto com URL, e a Lara
   * manda link em sete lugares: os seis templates de endereço (Google Maps) e o
   * pedido de avaliação. A tentativa falha, porque `link-preview-js` é peer
   * dependency OPCIONAL do baileys e não está instalada — cada falha despejava
   * um `ERR_MODULE_NOT_FOUND` com stack trace inteiro no log, e a mensagem saía
   * sem card de todo jeito.
   *
   * ⚠️ A escolha foi SILENCIAR, não instalar (Thiago, 23/10/2026): instalar
   * faria os cards passarem a aparecer, e isso é mudança no que o paciente vê
   * em template que a Marina aprovou. Para ligar depois: instalar
   * `link-preview-js` e tirar o `linkPreview` daqui.
   */
  private textoParaOSocket(
    text: string,
  ): import('@whiskeysockets/baileys').AnyMessageContent {
    return {
      text,
      linkPreview: null,
    } as unknown as import('@whiskeysockets/baileys').AnyMessageContent;
  }

  private podeSair(
    alvo: string,
    tipo: 'texto' | 'imagem' | 'documento' | 'presenca',
    origem?: string,
  ): boolean {
    const ok = this.opts.podeEntregar?.({ alvo, origem, tipo }) ?? true;
    if (!ok) {
      logger.warn(
        { alvo, tipo, origem: origem ?? 'turno' },
        'egresso: RECUSADO pela política (observação)',
      );
    }
    return ok;
  }

  async sendMessage(
    jid: string,
    text: string,
    origem?: string,
  ): Promise<ResultadoDoEnvio> {
    if (!this.podeSair(jid, 'texto', origem)) return 'recusado';
    // Instância secundária tem número próprio, e ASSISTANT_HAS_OWN_NUMBER diz
    // que o bot tem o dele: nos dois casos fromMe já basta e nada é marcado.
    const prefixed =
      this.opts.groupFolderOwner || ASSISTANT_HAS_OWN_NUMBER
        ? text
        : `${BOT_MARK}${text}`;

    if (!this.connected) {
      this.outgoingQueue.push({ jid, text: prefixed, origem });
      logger.info(
        { jid, length: prefixed.length, queueSize: this.outgoingQueue.length },
        'WA disconnected, message queued',
      );
      return 'enfileirado';
    }
    const target = await this.resolveWaJid(jid);
    if (!target) {
      // ⛔ Número sem WhatsApp: recusa em vez de "sent" para o vazio.
      // Devolve `recusado`, não `enviado` — quem chamou precisa saber que a
      // mensagem NÃO chegou, senão o marcador do pipeline grava como entregue.
      return 'recusado';
    }
    try {
      const sent = await this.sock.sendMessage(
        target,
        this.textoParaOSocket(prefixed),
      );
      this.rememberSentId(sent?.key?.id);
      this.recordBotSentId(target, sent?.key?.id);
      this.auditSecondaryDm(target, 'text', prefixed);
      logger.info({ jid, target, length: prefixed.length }, 'Message sent');
      return 'enviado';
    } catch (err) {
      this.outgoingQueue.push({ jid, text: prefixed, origem });
      logger.warn(
        { jid, err, queueSize: this.outgoingQueue.length },
        'Failed to send, message queued',
      );
      return 'enfileirado';
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  ownsJid(jid: string): boolean {
    // Secondary instances (groupFolderOwner set) are outbound-only — don't claim inbound JIDs
    if (this.opts.groupFolderOwner) return false;
    return jid.endsWith('@g.us') || jid.endsWith('@s.whatsapp.net');
  }

  ownsGroup(folder: string): boolean {
    return this.opts.groupFolderOwner === folder;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.sock?.end(undefined);
  }

  async setTyping(
    jid: string,
    isTyping: boolean,
    origem?: string,
  ): Promise<void> {
    // Desligar presença é sempre permitido: não revela atividade, e se algo
    // ligou por engano, desligar é o conserto.
    if (isTyping && !this.podeSair(jid, 'presenca', origem)) return;
    try {
      const status = isTyping ? 'composing' : 'paused';
      logger.debug({ jid, status }, 'Sending presence update');
      await this.sock.sendPresenceUpdate(status, jid);
    } catch (err) {
      logger.debug({ jid, err }, 'Failed to update typing status');
    }
  }

  async syncGroups(force: boolean): Promise<void> {
    return this.syncGroupMetadata(force);
  }

  async syncGroupMetadata(force = false): Promise<void> {
    if (!force) {
      const lastSync = getLastGroupSync();
      if (lastSync) {
        const lastSyncTime = new Date(lastSync).getTime();
        if (Date.now() - lastSyncTime < GROUP_SYNC_INTERVAL_MS) {
          logger.debug({ lastSync }, 'Skipping group sync - synced recently');
          return;
        }
      }
    }

    try {
      logger.info('Syncing group metadata from WhatsApp...');
      const groups = await this.sock.groupFetchAllParticipating();

      let count = 0;
      for (const [jid, metadata] of Object.entries(groups)) {
        if (metadata.subject) {
          updateChatName(jid, metadata.subject);
          count++;
        }
      }

      setLastGroupSync();
      logger.info({ count }, 'Group metadata synced');
    } catch (err) {
      logger.error({ err }, 'Failed to sync group metadata');
    }
  }

  /**
   * JID de quem mandou, preferindo o telefone ao LID.
   *
   * O WhatsApp passou a endereçar tudo por LID (`195421196562669@lid`), um
   * identificador de privacidade que NÃO é telefone — inclusive em conversa
   * individual. Em 05/10/2026 isso fez a marcação no iClinic recusar o próprio
   * paciente: `agendamento.ts` tirava o "telefone" do JID, o LID virava 15
   * dígitos quaisquer, e a conferência de identidade (nome + nascimento +
   * telefone) batia só no nascimento. O banco mostrava o sintoma de lado:
   * `chat_jid` = `558681512111@s.whatsapp.net` e `sender` = o LID, a mesma
   * pessoa.
   *
   * O telefone vem no próprio stanza: em grupo no `participantAlt`, em conversa
   * individual no `remoteJidAlt` (`decode-wa-message.js`). Esta é a mesma
   * precedência do `getKeyAuthor` do baileys. O `translateJid` fica como
   * segunda tentativa, para quando o servidor não anexa o PN.
   *
   * Pode sobrar um `@lid` mesmo assim — o servidor não garante o `senderAlt`.
   * Isso não é detalhe: quem conferir identidade com esse valor vai recusar
   * gente de verdade, então avisamos no log e `telefoneDoJid` (em
   * `agendamento.ts`) prefere não mandar telefone a mandar número inventado.
   */
  /**
   * O JID da CONVERSA, resolvendo o endereçamento por LID.
   *
   * ⛔ Em 07/11/2026 a DM no número principal passou a chegar com
   * `remoteJid` = `<lid>@lid` e o telefone em `remoteJidAlt`:
   *
   *     {"remoteJid":"202842866507806@lid",
   *      "remoteJidAlt":"558999204306@s.whatsapp.net",
   *      "addressingMode":"lid"}
   *
   * O host casa pasta e conversa por `@s.whatsapp.net`, então a mensagem
   * chegava, não batia com nada e se perdia — sem erro, sem log. A DM da Dra.
   * Marina parou de ser ouvida assim, e com ela o pipeline de avaliação: a
   * lista era apresentada seis vezes por dia e a aprovação nunca voltava.
   *
   * ⚠️ O `senderJid` logo abaixo JÁ fazia isto para o REMETENTE, com a mesma
   * precedência. Faltava para a conversa — e é por isso que o grupo do
   * atendimento continuou funcionando (lá o `participantAlt` já era usado) e
   * só a DM quebrou. Meia correção aplicada em 2026-10 a um problema que tinha
   * duas metades.
   *
   * ⚠️ Grupo não muda: `remoteJid` é `@g.us` e não traz alt.
   */
  private async chatJidDeEntrada(
    msg: import('@whiskeysockets/baileys').WAMessage,
  ): Promise<string> {
    const direto = jidDaConversa(msg.key);
    if (direto) return direto;
    return this.translateJid(msg.key.remoteJid || '');
  }

  private async senderJid(
    msg: import('@whiskeysockets/baileys').WAMessage,
  ): Promise<string> {
    const alt = msg.key.participantAlt || msg.key.remoteJidAlt;
    if (alt) return alt;

    const bruto = msg.key.participant || msg.key.remoteJid || '';
    if (!bruto) return '';

    const traduzido = await this.translateJid(bruto);
    if (traduzido.endsWith('@lid')) {
      logger.warn(
        { sender: traduzido },
        'Sender ficou em LID: sem telefone, conferência de identidade não fecha',
      );
    }
    return traduzido;
  }

  private async translateJid(jid: string): Promise<string> {
    if (!jid.endsWith('@lid')) return jid;
    const lidUser = jid.split('@')[0].split(':')[0];

    const cached = this.lidToPhoneMap[lidUser];
    if (cached) {
      logger.debug(
        { lidJid: jid, phoneJid: cached },
        'Translated LID to phone JID (cached)',
      );
      return cached;
    }

    try {
      const pn = await this.sock.signalRepository?.lidMapping?.getPNForLID(jid);
      if (pn) {
        const phoneJid = `${pn.split('@')[0].split(':')[0]}@s.whatsapp.net`;
        this.lidToPhoneMap[lidUser] = phoneJid;
        logger.info(
          { lidJid: jid, phoneJid },
          'Translated LID to phone JID (signalRepository)',
        );
        return phoneJid;
      }
    } catch (err) {
      logger.debug({ err, jid }, 'Failed to resolve LID via signalRepository');
    }

    return jid;
  }

  private async flushOutgoingQueue(): Promise<void> {
    if (this.flushing || this.outgoingQueue.length === 0) return;
    this.flushing = true;
    try {
      logger.info(
        { count: this.outgoingQueue.length },
        'Flushing outgoing message queue',
      );
      while (this.outgoingQueue.length > 0) {
        const item = this.outgoingQueue.shift()!;
        const target = await this.resolveWaJid(item.jid);
        // ⚠️ Reavalia AQUI, não no enfileiramento: a política pode ter mudado
        // enquanto o item esperava a reconexão, e item atrasado entregue depois
        // é o caso que nenhuma trava no fluxo pega.
        if (!this.podeSair(item.jid, 'texto', item.origem)) continue;
        if (!target) continue; // número sem WhatsApp — ver `resolveWaJid`
        const sent = await this.sock.sendMessage(
          target,
          this.textoParaOSocket(item.text),
        );
        this.rememberSentId(sent?.key?.id);
        this.recordBotSentId(target, sent?.key?.id);
        this.auditSecondaryDm(target, 'text:queued', item.text);
        logger.info(
          { jid: item.jid, target, length: item.text.length },
          'Queued message sent',
        );
      }
    } finally {
      this.flushing = false;
    }
  }
}

registerChannel('whatsapp', (opts: ChannelOpts) => new WhatsAppChannel(opts));
