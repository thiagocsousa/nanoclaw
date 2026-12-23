/**
 * Revisão humana: a resposta vai ao grupo antes de ir ao paciente.
 *
 * ## Por que existe
 *
 * Decisão do Thiago em 17/10/2026, antes de abrir para pacientes de verdade:
 * *"queria que enviasse a resposta pro grupo de atendimento, para avaliarmos
 * antes de responder ao paciente, e após autorização enviar pra ele. Acho que
 * ficaríamos mais confortáveis com essa alternativa antes de deixar 100%
 * automatizado."*
 *
 * É uma fase de confiança, não o desenho final: a tabela de templates já
 * garante que o TEXTO foi aprovado por humano uma vez, e o que a revisão
 * acrescenta é conferir se foi o texto CERTO para aquela pergunta. Os dois
 * erros da passada 13 ("campimetria e OCT" respondido com a tabela de preços,
 * cobertura de EXAME respondida com a da cirurgia) são exatamente o que ela
 * pega e nenhuma guarda pegaria: os dois textos estavam corretos, só não
 * respondiam o que foi perguntado.
 *
 * ## Um passo de aprovação já foi removido antes, e não é o mesmo
 *
 * `agendamento.ts` registra que eu havia construído aprovação para a MARCAÇÃO e
 * removido, porque "uma pessoa clicando confirmar três minutos depois" não
 * protege contra colisão de horário. Aquele argumento é sobre uma corrida de
 * escrita. Aqui o risco é outro: resposta errada chegando ao paciente, que uma
 * pessoa lendo três minutos depois pega muito bem.
 *
 * ## O que NÃO passa por revisão
 *
 * Escalonamento. O caso já está na mão de um humano, e pedir que ele aprove uma
 * mensagem que diz "olha isto" é uma volta inútil.
 *
 * ## Marcação já aconteceu quando o texto chega aqui
 *
 * ⚠️ Em `aceita_horario`, o `marca()` escreve na agenda ANTES de o texto ser
 * enviado, e a revisão não desfaz isso. Segurar a escrita seria pior: a vaga
 * pode ser tomada enquanto a confirmação espera aprovação, e aí o paciente
 * recebe um "está agendado" sobre um horário que outro levou.
 *
 * Então, nesses casos, o horário JÁ ESTÁ na agenda e só falta avisar o
 * paciente. A mensagem para o grupo diz isso com todas as letras, e a pendência
 * entra como urgente: esquecer dela deixa alguém com consulta marcada e sem
 * saber.
 */
import fs from 'fs';
import path from 'path';

import { GROUPS_DIR } from './config.js';
import { readEnvFile } from './env.js';
import { destinoDoAviso, proximoDegrau } from './escalation-sla.js';
import { logger } from './logger.js';

const envConfig = readEnvFile([
  'REVISAO_HUMANA_FOLDERS',
  'REVISAO_JID',
  'REVISAO_FOLDER',
  'OBSERVACAO_FOLDERS',
]);

function env(key: string, fallback = ''): string {
  return process.env[key] || envConfig[key] || fallback;
}

const FOLDERS = new Set(
  env('REVISAO_HUMANA_FOLDERS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

/**
 * MODO OBSERVAÇÃO: a resposta vai para revisão e NUNCA sai ao paciente.
 *
 * Decisão do Thiago em 19/10/2026, para a semana de 20/10: a Lara passa a ler o
 * grupo real, calcula a resposta e manda só para o grupo de teste, para a equipe
 * julgar a coerência. Quem responde o paciente nessa semana é a secretária
 * humana.
 *
 * ⚠️ É TRAVA, não convenção. "Não vamos aprovar nenhuma" bastaria se ninguém
 * errasse: um `ok R7K2` digitado por engano no grupo liberaria mensagem para um
 * paciente REAL. Em observação o `aprova` recusa, então o erro não tem como
 * acontecer.
 *
 * E desliga a cobrança e o alarme do SLA (o Thiago pediu o alarme desligado no
 * mesmo dia). Sem isso, TODA resposta da semana ficaria pendente para sempre,
 * gerando cobrança e alarme em cada conversa — e aviso que aparece em tudo é
 * aviso que ninguém lê, que é o defeito já documentado neste projeto.
 */
const OBSERVACAO = new Set(
  env('OBSERVACAO_FOLDERS')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

/** Um chat de GRUPO. DM é o que não é. */
function ehGrupo(chatJid?: string): boolean {
  return !!chatJid && chatJid.endsWith('@g.us');
}

/**
 * Observação vale por CHAT, não pela pasta inteira.
 *
 * Primeira versão era por pasta, e isso forçava uma pasta nova só para as DMs —
 * que exigiria duplicar `templates.json`, `CLAUDE.md`, o FAQ e os scripts,
 * porque o container monta SÓ a própria pasta do grupo (`container-runner.ts`) e
 * um symlink para a pasta vizinha fica pendurado lá dentro. Duas tabelas
 * divergindo é o defeito que mais custou neste projeto.
 *
 * Com a trava por chat, as DMs de paciente moram na MESMA pasta do grupo de
 * teste: tabela única, CLAUDE.md único, scripts únicos. A memória de conversa já
 * é por `chatJid`, então as conversas não se misturam.
 *
 * ⚠️ E o chat do GRUPO continua respondendo normalmente — é o que a suíte
 * precisa. Pôr a pasta inteira em observação calaria a passada.
 */
export function emObservacao(groupFolder?: string, chatJid?: string): boolean {
  if (!groupFolder || !OBSERVACAO.has(groupFolder)) return false;
  // Sem chat, a pergunta é "esta pasta tem observação ligada?" — usada pela
  // validação de configuração no startup.
  if (chatJid === undefined) return true;
  return !ehGrupo(chatJid);
}

/**
 * A resposta deste turno fica RETIDA, em vez de ir ao paciente?
 *
 * ⛔ Nasceu de um incidente em produção em 20/10/2026: com a observação ligada,
 * 13 mensagens "Só um instante." chegaram a 5 pacientes reais a partir do
 * número principal — uma paciente que tinha escrito que o olho estava doendo
 * recebeu seis.
 *
 * O host excluía `escalar` da retenção, e a exclusão está CERTA para o modo
 * revisão: o humano já vai ver o caso, pedir que ele aprove a mensagem que diz
 * "olha isto" é volta inútil. **Em observação a premissa inverte**: o objetivo é
 * que NADA chegue ao paciente, e "Só um instante." é uma mensagem ao paciente.
 * E escalonamento é o desfecho mais comum de uma DM desconhecida, então era o
 * caminho principal, não borda.
 *
 * O humano continua avisado de qualquer forma: quem notifica é `escala()`, no
 * executor, que não passa por aqui. O que esta decisão governa é a ENTREGA.
 *
 * É função pura e exportada de propósito: a versão anterior era um `if` inline
 * no meio de 700 linhas de `index.ts`, sem teste possível, e foi exatamente ali
 * que o furo morou.
 */
export function retemResposta(
  groupFolder: string,
  chatJid: string,
  acao: string,
): boolean {
  if (!pastasComRevisao().includes(groupFolder)) return false;
  if (acao !== 'escalar') return true;
  return emObservacao(groupFolder, chatJid);
}

/**
 * O paciente pode ver "digitando…" neste chat?
 *
 * ⛔ Presença É egresso, e passava por fora de toda trava de texto: o
 * `setTyping` do início do turno dispara 169 linhas ANTES da retenção, então em
 * observação o paciente via atividade do número da clínica mesmo quando nada
 * seria enviado.
 */
export function podeMostrarPresenca(
  groupFolder: string,
  chatJid: string,
): boolean {
  return !emObservacao(groupFolder, chatJid);
}

/**
 * Valida a pasta de observação de DM pedida por env.
 *
 * ⛔ É a trava de CONFIGURAÇÃO, e protege a única falha que importa nesta
 * semana: ler DM de paciente numa pasta que NÃO está em observação faria a Lara
 * RESPONDER paciente real. A diferença entre observar e ir ao ar é uma linha de
 * `.env`, e um erro de digitação não pode decidir isso.
 *
 * Devolve a pasta quando é segura, e `''` com o motivo quando não é — quem
 * chama registra o motivo no log e segue sem observação, que é o estado seguro.
 */
export function pastaDeObservacaoDeDm(pedida: string): {
  folder: string;
  motivo?: string;
} {
  const p = pedida.trim();
  if (!p) return { folder: '' };
  if (!emObservacao(p)) {
    return {
      folder: '',
      motivo: `a pasta "${p}" não está em OBSERVACAO_FOLDERS, e sem isso a resposta iria ao paciente`,
    };
  }
  if (!wantsRevisaoHumana(p)) {
    return {
      folder: '',
      motivo: `a pasta "${p}" não está em REVISAO_HUMANA_FOLDERS, então a resposta não tem para onde ir e ninguém observaria nada`,
    };
  }
  return { folder: p };
}

/**
 * Para onde vai a resposta a revisar, e de onde a aprovação é aceita.
 *
 * ⚠️ Default é o destino do escalonamento, que hoje é a DM do Thiago — NÃO o
 * grupo de atendimento. O Thiago pediu o grupo, então em produção isto precisa
 * do `REVISAO_JID` apontando para lá. Sem env próprio, um `ok R7K2` mandado no
 * grupo seria ignorado em silêncio, que é o pior desfecho possível: a recepção
 * acha que aprovou e o paciente não recebe nada.
 */
function destino(): { jid: string; folder: string } {
  const padrao = destinoDoAviso();
  return {
    jid: env('REVISAO_JID', padrao.jid),
    folder: env('REVISAO_FOLDER', padrao.folder),
  };
}

export function destinoDaRevisao(): { jid: string; folder: string } {
  return destino();
}

export function wantsRevisaoHumana(groupFolder?: string): boolean {
  return !!groupFolder && FOLDERS.has(groupFolder);
}

/** Só de onde a revisão foi pedida se aceita a aprovação. */
export function podeAprovar(jid: string): boolean {
  return FOLDERS.size > 0 && jid === destino().jid;
}

export interface RespostaPendente {
  codigo: string;
  /** epoch ms de quando ficou pronta */
  quando: number;
  /** Para quem vai, depois de aprovada. */
  chatJid: string;
  /**
   * As mensagens já divididas e já inspecionadas pela guarda. Guardadas como
   * lista, e não como texto com separador dentro, porque na aprovação elas são
   * enviadas VERBATIM: a guarda não roda de novo (já rodou) e a cadência humana
   * não se aplica (o tempo de revisão já foi a espera).
   */
  partes: string[];
  intencao: string;
  /** O que o paciente perguntou, para quem revisa julgar se a resposta cabe. */
  pergunta: string;
  /**
   * O contato era NOVO quando a proposta nasceu? (21/12/2026.)
   *
   * ⛔ Existe para quem JULGA, não para o host. Desde 12/12 a Lara só abre turno
   * para contato novo; em observação esse gate afrouxa, porque nada chega ao
   * paciente e o catálogo de quem VOLTA (`cancelar_consulta`,
   * `remarcar_consulta`, `nota_fiscal_pf`) precisa entrar na amostra — sem isso
   * ele nunca é exercitado e nunca gera confiança.
   *
   * Mas as duas propostas se julgam diferente: a de contato conhecido é um turno
   * no MEIO de uma conversa que a recepção já atendia, então a Lara a vê sem
   * contexto, e errar ali diz menos sobre ela do que errar numa abertura.
   * Esconder isso de quem revisa produziria um número injusto contra ela.
   *
   * Opcional porque pendência antiga não tem o campo.
   */
  contatoNovo?: boolean;
  /** A marcação na agenda já foi feita e só falta avisar. */
  jaMarcou?: boolean;
  cobrado?: boolean;
  alarmado?: boolean;
  /** Aprovada e em voo. Só sai da fila quando a entrega confirma. */
  enviando?: boolean;
}

const ARQUIVO = 'respostas_pendentes.json';
const ALFABETO = 'ABCDEFGHJKMNPQRTUVWXY34679';

function arquivo(folder: string): string {
  return path.join(GROUPS_DIR, folder, ARQUIVO);
}

export function lePendentes(folder: string): RespostaPendente[] {
  try {
    const d = JSON.parse(fs.readFileSync(arquivo(folder), 'utf-8'));
    return Array.isArray(d) ? (d as RespostaPendente[]) : [];
  } catch {
    return [];
  }
}

function grava(folder: string, itens: RespostaPendente[]): void {
  try {
    const alvo = arquivo(folder);
    fs.mkdirSync(path.dirname(alvo), { recursive: true });
    const tmp = `${alvo}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(itens, null, 2));
    fs.renameSync(tmp, alvo);
  } catch (err) {
    // ⚠️ Diferente da memória de conversa, perder isto NÃO é degradação
    // aceitável: a resposta some e o paciente fica sem nada. Por isso o erro é
    // logado como error, e quem chama trata a falha.
    logger.error({ err, folder }, 'revisao: NÃO gravou a pendência');
    throw err;
  }
}

function geraCodigo(usados: Set<string>): string {
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let j = 0; j < 4; j++) {
      c += ALFABETO[Math.floor(Math.random() * ALFABETO.length)];
    }
    if (!usados.has(c)) return c;
  }
  return `R${Date.now().toString(36).slice(-3).toUpperCase()}`;
}

/** Guarda a resposta e devolve o código para quem revisa aprovar. */
export function registraParaRevisao(
  folder: string,
  dados: Omit<RespostaPendente, 'codigo' | 'quando'>,
): RespostaPendente {
  const itens = lePendentes(folder);
  const p: RespostaPendente = {
    ...dados,
    codigo: geraCodigo(new Set(itens.map((x) => x.codigo))),
    quando: Date.now(),
  };
  itens.push(p);
  grava(folder, itens);
  return p;
}

/**
 * O "nao CODIGO" de quem revisa: a proposta estava ERRADA.
 *
 * ⚠️ Separado do `codigoDaBaixa` de propósito, e não unificado num
 * `vereditoDaMensagem`. "ok CODIGO" já tem dois significados no sistema (baixa
 * de escalonamento e aprovação de resposta) e o laço de mensagens resolve essa
 * ambiguidade por ordem. Enfiar um terceiro significado na mesma função faria a
 * ordem decidir coisa demais; "nao" é inequívoco e fica à parte.
 *
 * ⚠️ Aceita "nao", "não", "n" e "errado". NÃO aceita "no" — em português é
 * preposição ("no grupo"), e um "no R7K2" seria fácil de digitar sem querer.
 */
export function codigoDoNao(texto: string): string | undefined {
  const m = texto
    .trim()
    .match(/^(?:n[aã]o|n|errado|errou|ruim)\s+([A-Za-z0-9]{4})\b/i);
  return m ? m[1].toUpperCase() : undefined;
}

/**
 * A pendência daquele código, e a pasta onde está. Para quem precisa do OBJETO
 * e não só de "existe" — o veredito grava a intenção e o contatoNovo.
 */
export function achaPendente(
  codigo: string,
): { folder: string; pendente: RespostaPendente } | undefined {
  for (const folder of FOLDERS) {
    const p = lePendentes(folder).find(
      (x) => x.codigo.toUpperCase() === codigo.toUpperCase(),
    );
    if (p) return { folder, pendente: p };
  }
  return undefined;
}

/**
 * Grava o julgamento de uma proposta, SEM enviar nada.
 *
 * ⛔ É o instrumento que faltava para "até eu confiar nela" poder chegar. A
 * observação roda desde outubro e acumulou 777 propostas com ZERO registro de
 * acerto — não por negligência, mas porque `aprova` recusa em observação (de
 * propósito: um `ok` digitado por engano liberaria mensagem a paciente real) e
 * não havia onde anotar o julgamento.
 *
 * ⚠️ APPEND, nunca reescreve. Veredito é histórico: mudar de ideia sobre uma
 * proposta é uma LINHA NOVA, não uma correção da anterior — senão a contagem
 * depende de quem editou por último.
 *
 * ⚠️ Não bloqueia nada se falhar. Perder um veredito custa uma amostra; quebrar
 * o laço de mensagens custa o atendimento.
 */
export function registraVeredito(
  folder: string,
  p: RespostaPendente,
  certo: boolean,
): void {
  try {
    const fp = path.join(GROUPS_DIR, folder, 'vereditos.jsonl');
    fs.appendFileSync(
      fp,
      JSON.stringify({
        codigo: p.codigo,
        quando: new Date().toISOString(),
        certo,
        intencao: p.intencao,
        contatoNovo: p.contatoNovo,
        // ⛔ A pergunta do paciente NÃO entra. O veredito é para contar acerto,
        // e este arquivo vive na pasta do grupo — texto de paciente aqui seria
        // dado clínico guardado sem precisar. O `codigo` liga à pendência, que
        // já o tem.
      }) + '\n',
      'utf-8',
    );
  } catch (err) {
    logger.warn({ err, folder, codigo: p.codigo }, 'veredito: não gravou');
  }
}

/** A mensagem que o grupo recebe. */
export function textoDaRevisao(
  p: RespostaPendente,
  observacao = false,
): string {
  const corpo = p.partes.map((t, i) => `*${i + 1}.* ${t}`).join('\n\n');
  const aviso = p.jaMarcou
    ? '\n\n⚠️ *O horário JÁ ESTÁ na agenda da Clínica nas Nuvens.* Falta só avisar o paciente.'
    : '';
  // Em observação não promete envio: dizer "responda ok" seria convidar a
  // liberar mensagem para paciente real numa semana em que isso não é o acordo.
  // ⚠️ Em observação o fecho PEDE JULGAMENTO (21/12/2026). Antes ele só avisava
  // que nada tinha sido enviado — correto e inútil: dois meses de observação
  // produziram 777 propostas e NENHUM registro de "esta estava certa", porque o
  // julgamento acontecia na cabeça de quem lia e sumia na rolagem do grupo. Sem
  // registro, "até eu confiar nela" não tem como chegar: não há o que contar.
  //
  // O `ok` continua RECUSANDO o envio em observação — a trava é a mesma. O que
  // mudou é que agora ele também grava um veredito.
  const fecho = observacao
    ? `_Nada foi enviado ao paciente._\n\n` +
      `Responda *ok ${p.codigo}* se a resposta está certa, ou ` +
      `*nao ${p.codigo}* se não está. Fica registrado; nada é enviado.`
    : `Responda *ok ${p.codigo}* para enviar ao paciente.`;
  const cabeca = observacao
    ? `👁️ *Resposta que a Lara daria* · *${p.codigo}*`
    : `📝 *Resposta pronta* · *${p.codigo}*`;
  return (
    `${cabeca}\n\n` +
    `*Paciente:* ${p.pergunta}\n` +
    (p.contatoNovo === undefined
      ? ''
      : `_${p.contatoNovo ? 'Contato novo' : 'Contato conhecido — turno no meio de conversa que a recepção já atendia'}_\n`) +
    `\n` +
    `${corpo}${aviso}\n\n` +
    `${fecho}`
  );
}

/**
 * Marca a pendência como aprovada e devolve o que enviar. Idempotente.
 *
 * ⚠️ NÃO remove. A primeira versão tirava da fila e gravava ANTES do envio, e
 * aí um reinício ou uma falha de rede no meio apagava a única cópia: repetir
 * "ok CODIGO" não recuperava nada, e o paciente ficava sem a confirmação de
 * uma consulta que já estava marcada na agenda. Achado do review adversarial
 * do Codex em 19/10/2026.
 *
 * Quem envia chama `concluiEnvio` depois de a entrega ter acontecido.
 */
export function aprova(
  folder: string,
  codigo: string,
): RespostaPendente | undefined {
  const itens = lePendentes(folder);
  const p = itens.find((x) => x.codigo.toUpperCase() === codigo.toUpperCase());
  if (!p) return undefined;
  // ⚠️ A TRAVA. Em observação nada sai ao paciente, nem com `ok CODIGO`.
  // Decide pelo CHAT da pendência: na mesma pasta, o grupo de teste responde e
  // a DM de paciente não.
  if (emObservacao(folder, p.chatJid)) {
    logger.warn(
      { folder, codigo, chatJid: p.chatJid },
      'revisão: aprovação RECUSADA, chat em modo observação',
    );
    return undefined;
  }
  if (p.enviando) {
    // Já aprovada e em voo: não manda duas vezes.
    return undefined;
  }
  p.enviando = true;
  grava(folder, itens);
  return p;
}

/** Tira da fila, depois de a resposta ter chegado ao paciente. */
export function concluiEnvio(folder: string, codigo: string): void {
  const itens = lePendentes(folder).filter(
    (x) => x.codigo.toUpperCase() !== codigo.toUpperCase(),
  );
  grava(folder, itens);
}

/** Devolve à fila: o envio falhou e alguém precisa tentar de novo. */
export function devolveAFila(folder: string, codigo: string): void {
  const itens = lePendentes(folder);
  const p = itens.find((x) => x.codigo.toUpperCase() === codigo.toUpperCase());
  if (!p) return;
  p.enviando = false;
  grava(folder, itens);
}

/** Procura o código em todas as pastas com revisão ligada. */
export function aprovaEmQualquerPasta(
  codigo: string,
): { folder: string; pendente: RespostaPendente } | undefined {
  for (const folder of FOLDERS) {
    const p = aprova(folder, codigo);
    if (p) return { folder, pendente: p };
  }
  return undefined;
}

export function pastasComRevisao(): string[] {
  return [...FOLDERS];
}

export function salvaPendentes(
  folder: string,
  itens: RespostaPendente[],
): void {
  grava(folder, itens);
}

/** Depois disto, enviar faz mais mal que não enviar. */
export const VELHO_DEMAIS_MS = 24 * 60 * 60 * 1000;

/** "3 min", "2 h", "2 dias" — o que um humano lê sem converter. */
export function idadeLegivel(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 dia' : `${d} dias`;
}

/** O número do paciente, legível, sem o sufixo do jid. */
function numeroDe(chatJid: string): string {
  const cru = chatJid.split('@')[0] || '';
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(cru);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : cru;
}

/**
 * O texto da cobrança.
 *
 * ⛔ ELE PEDIA AÇÃO SEM DAR A INFORMAÇÃO QUE DECIDE A AÇÃO. Até 22/12/2026 era
 * sempre a mesma frase — "O paciente está sem resposta. Responda *ok CÓDIGO*
 * para enviar." — para três coisas diferentes:
 *
 * | o pendente é | responder `ok` é |
 * |---|---|
 * | paciente real, recente | exatamente o que se espera |
 * | artefato de passada (chat de GRUPO) | sujar a medição: o harness aprova sozinho |
 * | qualquer um, velho de dias | o incidente de 20/10, entregar fora de contexto |
 *
 * Naquele dia a fila tinha 18 pendentes: **7 de paciente (todos de dois dias
 * antes) e 11 de passada**. Ou seja, a instrução padrão estava errada em 17 dos
 * 18 — e o Thiago perguntou, com razão, se era para ele responder. Pedir `ok`
 * indiscriminadamente é o mesmo defeito do alarme de captura: gasta a atenção
 * que o caso real vai precisar.
 *
 * Agora o texto diz DE QUEM é, HÁ QUANTO TEMPO de verdade, e só pede `ok`
 * quando responder é de fato o certo.
 */
export function textoDaCobranca(
  p: Pick<RespostaPendente, 'codigo' | 'quando' | 'chatJid' | 'jaMarcou'>,
  agora: number,
): string {
  const idade = idadeLegivel(agora - p.quando);
  const velho = agora - p.quando >= VELHO_DEMAIS_MS;

  if (ehGrupo(p.chatJid)) {
    return (
      `🧪 *${p.codigo}* é de *passada*, não de paciente. Parado há ${idade}.\n\n` +
      'A suíte aprova sozinha. Não responda, porque um `ok` aqui entra no meio ' +
      'da medição.'
    );
  }

  if (velho) {
    return (
      `🗄️ *${p.codigo}* parado há *${idade}*, de ${numeroDe(p.chatJid)}\n\n` +
      'Velho demais para enviar, porque a resposta chegaria fora de contexto. ' +
      'Se ainda fizer falta, a recepção retoma a conversa à mão.'
    );
  }

  return (
    `⏰ *${p.codigo}* esperando aprovação há ${idade}\n\n` +
    `*Paciente:* ${numeroDe(p.chatJid)}\n\n` +
    `Ele está sem resposta. Responda *ok ${p.codigo}* para enviar.` +
    (p.jaMarcou
      ? '\n\n⚠️ O horário já está na agenda: ele não sabe ainda.'
      : '')
  );
}

/**
 * A escada de cobrança, reusando `proximoDegrau` do escalonamento.
 *
 * Reusar, e não copiar: duas escadas com os mesmos números em arquivos
 * diferentes divergem na primeira vez que alguém ajusta uma. Já aconteceu duas
 * vezes hoje com a mesma regra escrita em dois lugares (o escopo do
 * `empurra_trabalho` e a regex de telefone com e sem `\b`).
 *
 * Diferença de fundo em relação ao escalonamento: ali a cobrança é por um caso
 * esquecido; aqui é por um PACIENTE esperando uma resposta que já está pronta.
 * Nada sai sozinho — decisão do Thiago em 17/10/2026, com a alternativa de
 * enviar automaticamente após N minutos na mesa. Enviar sozinho faria a revisão
 * virar opcional: num dia corrido, tudo passaria sem ninguém ler.
 */
export interface RevisaoSlaDeps {
  sendMessage: (jid: string, texto: string, folder?: string) => unknown;
  tocaAlarme: () => Promise<void> | void;
}

export async function tickRevisaoSla(
  deps: RevisaoSlaDeps,
  agora: number = Date.now(),
): Promise<void> {
  const alvo = destino();
  for (const folder of FOLDERS) {
    const itens = lePendentes(folder);
    if (itens.length === 0) continue;
    let mudou = false;
    const cobrados: string[] = [];
    const alarmados: string[] = [];
    for (const p of itens) {
      // Em observação a pendência é só registro para leitura humana: ninguém vai
      // aprovar, então cobrar e alarmar seria ruído em cada conversa da semana.
      // Por CHAT: a pendência do grupo de teste continua sendo cobrada.
      if (emObservacao(folder, p.chatJid)) continue;
      // `proximoDegrau` lê `quando`, `cobrado`, `alarmado` e `urgente`. Uma
      // resposta com a marcação já feita é urgente: esquecer dela deixa alguém
      // com consulta na agenda e sem saber.
      const degrau = proximoDegrau(
        { ...p, motivo: '', pergunta: '', urgente: !!p.jaMarcou },
        agora,
      );
      if (degrau === 'nada') continue;
      if (degrau === 'cobrar') {
        mudou = true;
        cobrados.push(p.codigo);
        deps.sendMessage(alvo.jid, textoDaCobranca(p, agora), alvo.folder);
        logger.info({ folder, codigo: p.codigo }, 'revisão: cobrado');
      } else {
        await deps.tocaAlarme();
        logger.warn({ folder, codigo: p.codigo }, 'revisão: alarme');
        alarmados.push(p.codigo);
      }
    }
    // ⚠️ Relê ANTES de gravar, e só mexe nos códigos que ainda existem.
    //
    // `tocaAlarme` é await: durante ele uma aprovação pode tirar A da fila e
    // uma resposta nova pode inserir B. Gravar o snapshot antigo ressuscitava A
    // (que então seria enviada de novo) ou apagava B (deixando outro paciente
    // sem resposta). Achado do Codex, 19/10/2026 — e é corrida de verdade,
    // diferente das operações síncronas da memória de conversa.
    if (mudou || alarmados.length > 0) {
      const agora2 = lePendentes(folder);
      for (const p of agora2) {
        if (cobrados.includes(p.codigo)) p.cobrado = true;
        if (alarmados.includes(p.codigo)) {
          p.alarmado = true;
          p.cobrado = true;
        }
      }
      grava(folder, agora2);
    }
  }
}

/** De onde veio um egresso. Quem não declara é tratado como `turno`. */
export type OrigemDeEgresso =
  /** O turno da Lara: resposta, escalonamento, presença. */
  | 'turno'
  /** Script de pipeline da clínica, com origem fixa e aprovada. */
  | 'script'
  /** A revisão humana entregando o que FOI aprovado por uma pessoa. */
  | 'revisao'
  /** Aviso a humano: SLA, escalonamento, bloqueio da guarda. */
  | 'alerta';

/** O alvo é DM de pessoa, e não um grupo? */
export function ehDm(alvo: string): boolean {
  return !ehGrupo(alvo);
}

/**
 * Pode entregar isto, agora, neste alvo?
 *
 * ⛔ A trava da Fase 2, e ela existe porque a Fase 1 não é suficiente: as
 * decisões de retenção ficam em PONTOS do fluxo, e os egressos estão
 * espalhados antes e depois deles. Em 20/10/2026 eu enumerei os caminhos ao
 * paciente TRÊS vezes, com três resultados diferentes, afirmando nas duas
 * primeiras que estava coberto. Então a política não pode depender de a
 * enumeração estar certa: ela é consultada no instante do envio, por onde todo
 * egresso passa.
 *
 * ⚠️ Bloqueia por ORIGEM, não por alvo, e isso é o ponto. Bloquear por alvo —
 * "recusa qualquer DM de paciente observado" — quebraria quatro pipelines da
 * clínica que não têm relação com a Lara: o lembrete de consulta, a
 * auto-resposta, o PDF da nota fiscal e a avaliação pós-consulta. Um paciente
 * que escrevesse na semana deixaria de receber o lembrete da PRÓPRIA consulta,
 * o que é pior que o incidente original.
 *
 * ⚠️ Quem não declara origem é `turno`, ou seja falha FECHADO. Um chamador novo
 * que esqueça de declarar é recusado em observação, em vez de vazar — é o
 * inverso do que acontecia, e é a única parte do desenho que sobrevive a
 * alguém esquecer.
 */
export function podeEntregar(opts: {
  alvo: string;
  origem?: OrigemDeEgresso;
  /** A pasta sob a qual este alvo é atendido, quando se sabe. */
  folderDoAlvo?: string;
}): boolean {
  const origem = opts.origem ?? 'turno';
  // Grupo nunca é paciente: revisão, alerta e o próprio grupo de teste.
  if (!ehDm(opts.alvo)) return true;
  // Pipeline da clínica e entrega aprovada por humano passam sempre.
  if (origem !== 'turno') return true;
  // Sem pasta não há como saber se esta DM é observada. Em observação ligada,
  // recusar é o lado seguro do erro: o turno não fala com DM nenhuma.
  if (!opts.folderDoAlvo) return !algumaPastaEmObservacao();
  return !emObservacao(opts.folderDoAlvo, opts.alvo);
}

/** Alguma pasta está em observação neste momento? */
/**
 * A CAPTURA de DM de paciente está ligada?
 *
 * ⛔ NÃO CONFUNDIR COM `algumaPastaEmObservacao()`. São duas envs e duas
 * perguntas diferentes, e trocá-las já custou caro:
 *
 *   OBSERVACAO_FOLDERS     → pastas cuja RESPOSTA não é entregue ao paciente.
 *                            É a trava de segurança.
 *   DM_OBSERVACAO_FOLDER   → a pasta onde DM de paciente VIRA TURNO.
 *                            É o interruptor da captura.
 *
 * Em 18/11/2026 a Lara foi pausada comentando só `DM_OBSERVACAO_FOLDER`, e
 * `OBSERVACAO_FOLDERS` ficou intacta de propósito. A vigia da captura
 * perguntava pela segunda env e concluía que a observação estava ligada. Em
 * 02/12 ela avisou "nenhuma mensagem de paciente há 20365 min" — 14,1 dias,
 * exatamente o tempo desde a pausa. Alarme correto sobre um fato real,
 * respondendo à pergunta errada.
 *
 * Alarme falso é pior que alarme nenhum: ensina a ignorar o verdadeiro.
 *
 * Recebe o valor BRUTO da env para continuar pura e testável.
 */
export function capturaDeDmLigada(bruto: string): boolean {
  return pastaDeObservacaoDeDm(bruto).folder !== '';
}

export function algumaPastaEmObservacao(): boolean {
  return OBSERVACAO.size > 0;
}

/**
 * A chave da sessão do agente para este turno.
 *
 * ⛔ Medido em produção em 21/10/2026: a sessão era `sessions[group.folder]`, e
 * a observação põe TODAS as DMs de paciente na MESMA pasta. Resultado: um único
 * agente, com uma única sessão, atendendo todos os pacientes — e o contexto de
 * um entrando no turno de outro.
 *
 * O sintoma que revelou: a pergunta "Quanto custa a cirurgia refrativa?"
 * recebeu o texto de `menor_de_idade`, e o `id_mensagem` que o agente devolveu
 * apontava para uma mensagem de OUTRO paciente, noutra conversa. Não era erro
 * de classificação: era contexto cruzado.
 *
 * ⚠️ Em dado de saúde isso é sério por si, independente de nada chegar ao
 * paciente: a conversa de um estava visível no contexto do turno de outro.
 *
 * ⚠️ Composta, e SÓ para DM observada. A chave é usada na tabela `sessions`
 * (coluna `group_folder`) e consultada pelo `task-scheduler` por pasta; trocar
 * tudo por `chatJid` quebraria os dois. Grupo normal, DM do Thiago e DM da
 * Marina continuam com a pasta como chave.
 */
/**
 * O lote é só fala da CLÍNICA?
 *
 * ⚠️ Em DM observada isto decide se há turno. Desde 22/10/2026 a fala da
 * secretária é gravada como contexto (antes o canal a descartava, e a Lara lia
 * metade do diálogo) — mas ela não pode DISPARAR turno, senão a Lara responde
 * à própria clínica. O `requiresTrigger` da DM é `false`, então sem esta trava
 * qualquer mensagem nova dispararia.
 *
 * `every`, não `some`: lote com fala da clínica E do paciente É turno, e a
 * fala dela entra como contexto. Só lote INTEIRO da clínica não é.
 *
 * Lote vazio devolve `false`: "não há nada" não é "é da clínica", e devolver
 * `true` faria quem chama pular por engano.
 */
export function soFalaDaClinica(
  mensagens: Array<{ is_from_me?: boolean }>,
): boolean {
  return mensagens.length > 0 && mensagens.every((m) => !!m.is_from_me);
}

export function chaveDaSessao(groupFolder: string, chatJid: string): string {
  return emObservacao(groupFolder, chatJid)
    ? `${groupFolder}:${chatJid}`
    : groupFolder;
}
