import fs from 'fs';
import path from 'path';

import { GROUPS_DIR } from './config.js';
import { logger } from './logger.js';

/**
 * O que a conversa já contou, lembrado pelo HOST entre turnos.
 *
 * O classificador preenche slots do turno que está lendo. Quando o paciente
 * diz "e quanto fica a consulta?", esse turno não tem necessidade nem
 * convênio — ele os disse dois turnos atrás. Em 07/10/2026 isso fez a regra do
 * desconto (`temDescontoDeConsulta`) avaliar falso e o paciente ouvir R$ 430
 * quando devia ouvir R$ 300, mesmo com a regra já no host: ela estava certa e
 * não tinha de onde ler.
 *
 * Mesmo arranjo da oferta pendente em `agendamento.ts`: um arquivo por pasta,
 * uma entrada por conversa, podado na escrita. Deliberadamente NÃO é o
 * histórico da conversa — são só os poucos campos que decidem regra, porque
 * carregar conversa de paciente a cada turno seria dado de saúde circulando
 * sem necessidade.
 */
export interface SlotsLembrados {
  necessidade?: string;
  convenio?: string;
  /**
   * Nome e nascimento, normalmente vindos do CADASTRO depois do
   * `paciente_confirmado`. Sem guardá-los, a oferta de horário é registrada
   * sem nome e a marcação morre com "faltou: paciente" — aconteceu no E08 em
   * 16/10/2026, dois turnos depois de a Lara já saber quem era a pessoa.
   */
  nome?: string;
  nascimento?: string;
  /**
   * A cidade nunca era guardada, e a triagem a pede. Achado do review do Codex
   * em 17/10/2026: numa conversa em que cada mensagem traz um campo, o
   * classificador extrai só a mensagem atual — comportamento previsto aqui — e
   * a Lara voltava a pedir o que já tinha sido respondido.
   */
  cidade?: string;
  /**
   * Cadastros do iClinic com o telefone desta conversa. Buscar custa ~10 s de
   * Playwright com login, então é uma vez por conversa, não por turno.
   */
  candidatos?: Array<{
    id: number;
    nome: string;
    nascimento: string;
    convenio?: string;
    cidade?: string;
    ultima_consulta?: string;
  }>;
  /**
   * Já procuramos? Distinto de `candidatos` vazio: "procurei e não achei" não
   * pode virar "procuro de novo a cada mensagem".
   */
  buscouPaciente?: boolean;
  /**
   * Já perguntamos "é para você?" nesta conversa. Perguntar de novo a cada
   * turno seria pior que não perguntar.
   */
  perguntouPaciente?: boolean;
  /**
   * O cadastro que a PESSOA confirmou ser dela. Vai como `--paciente-id` na
   * marcação, e aí a conferência de três fatores do `iclinic_marcar.py` é
   * pulada de propósito: ela existe para quando NÃO se sabe o cadastro, e
   * aplicá-la a dados que vieram do próprio cadastro seria conferi-lo contra
   * si mesmo.
   */
  pacienteId?: number;
  /**
   * Já penduramos o convite de agendamento (`emenda_triagem`) nesta conversa?
   *
   * O documento de tom do Thiago (17/10/2026) põe "terminar todas as respostas
   * com perguntas de agendamento" e "convites desnecessários" na lista do que
   * evitar. O convite é iniciativa na primeira vez e insistência na segunda,
   * então ele sai uma vez e para.
   */
  convidou?: boolean;
  /**
   * Epoch ms de quando uma escalada MANDOU TEXTO ao paciente nesta conversa.
   *
   * ⛔ Enquanto isto estiver de pé e ninguém tiver respondido, a Lara não fala.
   * "Só um instante." dito uma vez significa que o caso é de gente; dito duas
   * vezes seguidas é a máquina avisando que não vai resolver, de novo. Saiu
   * medido na passada 4 (caso O06: dor + áudio) e nas M02/N05 da passada 3.
   *
   * ⚠️ Tem relógio PRÓPRIO, e não o `quando` do registro. O `quando` é
   * refrescado por qualquer escrita — guardar slot novo renovaria a espera sem
   * ninguém ter respondido nada.
   */
  escalouEm?: number;
  /**
   * A última intenção RESPONDIDA e quantas vezes seguidas ela saiu.
   *
   * O FAQ manda "escalar: se insistir" em pelo menos quatro blocos (voz,
   * preço de cirurgia, desconto, grau), e até 17/10/2026 nada contava
   * insistência: era regra escrita que nenhuma camada executava. O Thiago
   * cobrou no mesmo dia.
   *
   * Insistência, aqui, é a mesma resposta saindo de novo. Não é o paciente
   * escrevendo parecido: é o HOST tendo escolhido o mesmo texto outra vez, o
   * que significa que o texto não resolveu. Quem sabe isso é o host, sem a LLM
   * precisar julgar "ele está insistindo?".
   */
  ultimaIntencao?: string;
  repeticoes?: number;
  /**
   * Quando esta conversa COMEÇOU, em epoch ms.
   *
   * Existe para o expediente: a regra do Thiago (17/10/2026) é que quem iniciou
   * antes das 18h continua até encerrar ou escalar. O corte é no início, não em
   * cada mensagem — alguém que escreveu 17h55 e está no meio da triagem não
   * pode levar silêncio às 18h01.
   *
   * O TTL de 4 horas desta memória já delimita o que é "a mesma conversa": a
   * pessoa que volta no dia seguinte abre uma nova, e aí a regra vale de novo.
   */
  abertaEm?: number;
  /**
   * "sim"/"não" para lente de contato. Guardado porque muda a ANTECEDÊNCIA da
   * agenda: a pergunta é feita uma vez e a resposta vale pelo resto da
   * conversa, inclusive no turno em que o horário é de fato oferecido.
   */
  /**
   * A idade DITA pelo paciente ("tenho 62 anos").
   *
   * ⛔ ENTROU EM 21/12/2026 porque faltava, e a falta invertia uma regra
   * documentada em silêncio. `idade.ts` diz que "o slot `idade` VENCE o
   * nascimento" — e isso valia só no turno em que a pessoa digitava, porque
   * `lembraSlots`/`comLembrados` enumeram os campos à mão e `idade` não estava
   * na enumeração. No turno seguinte — inclusive o do `nunca_operou` e o que vai
   * à agenda — a regra se invertia sozinha.
   */
  idade?: string;
  usaLente?: string;
  /**
   * O que a conversa já disse sobre CIRURGIA DE CATARATA ANTERIOR: "sim", "nao"
   * ou ausente. (Thiago, 21/12/2026.)
   *
   * ⛔ Mora aqui, e não num slot do classificador, pela mesma razão da lente: a
   * resposta chega num turno e é consultada noutro, e slot de turno não
   * sobrevive. Ausente significa NÃO PERGUNTADO — nunca "não operou". A
   * diferença decide se a Lara pergunta ou se trata como suspeita de catarata,
   * e confundir as duas põe paciente em janela de plano a que não tem direito.
   */
  operou?: string;
  quando: number;
}

const ARQUIVO = 'slots_conversa.json';

/**
 * Quatro horas. Uma conversa de paciente se arrasta pela manhã inteira, e
 * esquecer no meio traz de volta o bug que isto conserta. Mas não é eterno:
 * o mesmo paciente voltando noutro dia para outro assunto não deve herdar o
 * convênio de antes. Quando o turno traz o dado, ele VENCE o lembrado.
 *
 * ⚠️ Em 22/10/2026 isto desceu para uma hora e voltou no mesmo dia. O pedido
 * era apertar "esta conversa ainda está viva?" na meia hora final do
 * expediente, e eu amarrei as duas coisas no mesmo prazo. Não são a mesma: uma
 * hora aqui faria o paciente que responde 70 minutos depois perder o convênio
 * lembrado e, pior, perder os CANDIDATOS da oferta em curso — a Lara oferece
 * três horários às 10h e o "2" das 11h10 não resolve mais. Quem quer o prazo
 * curto é o expediente, e ele agora tem o seu: `CONVERSA_VIVA_MS`.
 */
const VALIDO_MS = 4 * 60 * 60 * 1000;

function arquivo(folder: string): string {
  return path.join(GROUPS_DIR, folder, ARQUIVO);
}

function le(folder: string): Record<string, SlotsLembrados> {
  try {
    return JSON.parse(fs.readFileSync(arquivo(folder), 'utf-8')) as Record<
      string,
      SlotsLembrados
    >;
  } catch {
    return {};
  }
}

function grava(folder: string, todas: Record<string, SlotsLembrados>): void {
  const alvo = arquivo(folder);
  try {
    const tmp = `${alvo}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(todas, null, 2));
    fs.renameSync(tmp, alvo);
  } catch (err) {
    // Memória é conveniência: perdê-la degrada a resposta, não a quebra.
    logger.warn({ err, folder }, 'memoria-conversa: não consegui gravar');
  }
}

function vazio(v?: string): boolean {
  return !v || !v.trim();
}

/** Guarda o que este turno trouxe de novo, sem apagar o que já se sabia. */
export function lembraSlots(
  folder: string,
  chatJid: string,
  slots: {
    necessidade?: string;
    convenio?: string;
    nome?: string;
    nascimento?: string;
    cidade?: string;
    idade?: string;
  },
): void {
  const algumPreenchido = [
    slots.necessidade,
    slots.convenio,
    slots.nome,
    slots.nascimento,
    slots.cidade,
    slots.idade,
  ].some((v) => !vazio(v));
  if (!algumPreenchido) return;
  const agora = Date.now();
  const todas = Object.fromEntries(
    Object.entries(le(folder)).filter(([, v]) => agora - v.quando <= VALIDO_MS),
  );
  const antes = todas[chatJid];
  todas[chatJid] = {
    // Preserva o resto do registro. Sem o spread, gravar um slot apagava os
    // candidatos e as travas de "já busquei" e "já perguntei" — um teste pegou
    // a Lara perguntando "é para você?" duas vezes seguidas.
    ...antes,
    necessidade: vazio(slots.necessidade)
      ? antes?.necessidade
      : slots.necessidade,
    convenio: vazio(slots.convenio) ? antes?.convenio : slots.convenio,
    nome: vazio(slots.nome) ? antes?.nome : slots.nome,
    nascimento: vazio(slots.nascimento) ? antes?.nascimento : slots.nascimento,
    cidade: vazio(slots.cidade) ? antes?.cidade : slots.cidade,
    idade: vazio(slots.idade) ? antes?.idade : slots.idade,
    quando: agora,
  };
  grava(folder, todas);
}

/**
 * Os slots do turno completados pelo que a conversa já disse.
 * O turno atual SEMPRE vence: quem acabou de falar está mais certo.
 */
export function comLembrados<
  T extends {
    necessidade?: string;
    convenio?: string;
    nome?: string;
    nascimento?: string;
    cidade?: string;
    idade?: string;
  },
>(folder: string, chatJid: string, slots: T): T {
  const m = le(folder)[chatJid];
  if (!m || Date.now() - m.quando > VALIDO_MS) return slots;
  return {
    ...slots,
    necessidade: vazio(slots.necessidade) ? m.necessidade : slots.necessidade,
    convenio: vazio(slots.convenio) ? m.convenio : slots.convenio,
    nome: vazio(slots.nome) ? m.nome : slots.nome,
    nascimento: vazio(slots.nascimento) ? m.nascimento : slots.nascimento,
    cidade: vazio(slots.cidade) ? m.cidade : slots.cidade,
    idade: vazio(slots.idade) ? m.idade : slots.idade,
  };
}

/** Guarda o resultado da busca por telefone, inclusive quando não achou. */
export function lembraCandidatos(
  folder: string,
  chatJid: string,
  candidatos: Array<{
    id: number;
    nome: string;
    nascimento: string;
    convenio?: string;
    cidade?: string;
    ultima_consulta?: string;
  }>,
): void {
  const agora = Date.now();
  const todas = Object.fromEntries(
    Object.entries(le(folder)).filter(([, v]) => agora - v.quando <= VALIDO_MS),
  );
  const antes = todas[chatJid];
  todas[chatJid] = {
    ...antes,
    candidatos,
    buscouPaciente: true,
    quando: agora,
  };
  grava(folder, todas);
}

/** O que a busca por telefone achou, e se ela já aconteceu. */
export function candidatosLembrados(
  folder: string,
  chatJid: string,
): {
  buscou: boolean;
  candidatos: Array<{
    id: number;
    nome: string;
    nascimento: string;
    convenio?: string;
    cidade?: string;
    ultima_consulta?: string;
  }>;
} {
  const m = le(folder)[chatJid];
  if (!m || Date.now() - m.quando > VALIDO_MS) {
    return { buscou: false, candidatos: [] };
  }
  return { buscou: !!m.buscouPaciente, candidatos: m.candidatos ?? [] };
}

/** Guarda o cadastro que a pessoa confirmou ser dela. */
export function lembraPacienteConfirmado(
  folder: string,
  chatJid: string,
  pacienteId: number,
): void {
  const todas = le(folder);
  todas[chatJid] = { ...todas[chatJid], pacienteId, quando: Date.now() };
  grava(folder, todas);
}

/** O cadastro confirmado nesta conversa, se houve. */
export function pacienteConfirmado(
  folder: string,
  chatJid: string,
): number | undefined {
  const m = le(folder)[chatJid];
  if (!m || Date.now() - m.quando > VALIDO_MS) return undefined;
  return m.pacienteId;
}

/** Marca que a pergunta de confirmação já foi feita nesta conversa. */
export function marcaPerguntouPaciente(folder: string, chatJid: string): void {
  const agora = Date.now();
  const todas = le(folder);
  todas[chatJid] = {
    ...todas[chatJid],
    perguntouPaciente: true,
    quando: agora,
  };
  grava(folder, todas);
}

/** Já perguntamos de quem é a consulta nesta conversa? */
export function jaPerguntouPaciente(folder: string, chatJid: string): boolean {
  const m = le(folder)[chatJid];
  return !!m && Date.now() - m.quando <= VALIDO_MS && !!m.perguntouPaciente;
}

/**
 * A conversa passou a ser sobre OUTRA pessoa. Esquece quem era.
 *
 * Achado do review adversarial do Codex em 17/10/2026, e é o mais perigoso dos
 * três altos. O `paciente_outro` chamava `lembraCandidatos(..., [])` para
 * limpar os candidatos — mas essa função preserva o resto do registro pelo
 * spread, de propósito, e o resto inclui `pacienteId`. O id do TITULAR
 * continuava lá. A marcação o manda como `--paciente-id`, e o script pula a
 * conferência de três fatores justamente quando recebe esse id: a consulta
 * pedida para a filha era vinculada ao pai, sem nada detectar.
 *
 * Nome e nascimento vão junto porque vieram do mesmo cadastro errado. E a
 * oferta pendente também precisa morrer, mas ela vive noutro arquivo
 * (`agendamento.ts`), então quem chama isto cuida dela — está dito aqui porque
 * esquecer metade é o que criou o bug.
 */
export function esqueceQuemEra(folder: string, chatJid: string): void {
  const todas = le(folder);
  const antes = todas[chatJid];
  if (!antes) return;
  todas[chatJid] = {
    ...antes,
    candidatos: [],
    buscouPaciente: true,
    pacienteId: undefined,
    nome: undefined,
    nascimento: undefined,
    cidade: undefined,
    quando: Date.now(),
  };
  grava(folder, todas);
}

/** Guarda a resposta sobre lente de contato. */
export function lembraLente(
  folder: string,
  chatJid: string,
  usaLente: string,
): void {
  const todas = le(folder);
  todas[chatJid] = { ...todas[chatJid], usaLente, quando: Date.now() };
  grava(folder, todas);
}

export function lembraOperou(
  folder: string,
  chatJid: string,
  operou: string,
): void {
  const todas = le(folder);
  todas[chatJid] = { ...todas[chatJid], operou, quando: Date.now() };
  grava(folder, todas);
}

/**
 * O que a conversa já disse sobre catarata operada: "sim", "nao" ou undefined.
 *
 * ⚠️ `undefined` é NÃO PERGUNTADO, não "não operou". Quem chama tem de tratar os
 * dois como coisas diferentes — ver o comentário do campo.
 */
export function operouLembrado(
  folder: string,
  chatJid: string,
): string | undefined {
  const m = le(folder)[chatJid];
  if (!m || Date.now() - m.quando > VALIDO_MS) return undefined;
  return m.operou;
}

/** O que a conversa já disse sobre lente: "sim", "nao", ou undefined. */
export function lenteLembrada(
  folder: string,
  chatJid: string,
): string | undefined {
  const m = le(folder)[chatJid];
  if (!m || Date.now() - m.quando > VALIDO_MS) return undefined;
  return m.usaLente;
}

/** Marca que o convite de agendamento já foi pendurado nesta conversa. */
export function marcaConvidou(folder: string, chatJid: string): void {
  const todas = le(folder);
  todas[chatJid] = { ...todas[chatJid], convidou: true, quando: Date.now() };
  grava(folder, todas);
}

/** Já convidamos para agendar nesta conversa? */
export function jaConvidou(folder: string, chatJid: string): boolean {
  const m = le(folder)[chatJid];
  return !!m && Date.now() - m.quando <= VALIDO_MS && !!m.convidou;
}

/**
 * Teto da espera por gente.
 *
 * ⚠️ Existe para o silêncio não ser PERMANENTE, e o motivo é concreto: a
 * recepção da clínica às vezes retorna por TELEFONE. Aí nenhum evento aparece
 * no `atendimento_sla.jsonl`, a marca nunca é limpa, e a Lara ficaria muda
 * para aquele número para sempre. Mudez permanente por engano é pior que uma
 * repetição depois de quatro horas.
 *
 * Quatro horas é o mesmo horizonte do `VALIDO_MS`: passado isso, é outra
 * conversa.
 */
export const ESPERA_HUMANO_MS = VALIDO_MS;

/** Uma escalada mandou texto ao paciente agora; a partir daqui, silêncio. */
export function marcaEscalouComTexto(folder: string, chatJid: string): void {
  const todas = le(folder);
  todas[chatJid] = {
    ...todas[chatJid],
    escalouEm: Date.now(),
    quando: Date.now(),
  };
  grava(folder, todas);
}

/**
 * Desde quando esta conversa espera um humano, ou `undefined`.
 *
 * Não diz se o humano JÁ respondeu — isso é `humanoRespondeuDepois`, em
 * `aguarda-humano.ts`, que lê o eco do device. Aqui é só "quando escalamos".
 */
export function escalouComTextoEm(
  folder: string,
  chatJid: string,
): number | undefined {
  const m = le(folder)[chatJid];
  if (!m?.escalouEm) return undefined;
  return Date.now() - m.escalouEm <= ESPERA_HUMANO_MS ? m.escalouEm : undefined;
}

/** O humano respondeu (ou a espera venceu): a Lara volta a falar. */
export function limpaEsperaDeHumano(folder: string, chatJid: string): void {
  const todas = le(folder);
  if (!todas[chatJid]?.escalouEm) return;
  const { escalouEm: _ignorado, ...resto } = todas[chatJid];
  todas[chatJid] = { ...resto, quando: Date.now() };
  grava(folder, todas);
}

/**
 * Quantas vezes seguidas esta intenção foi respondida, contando esta.
 *
 * Grava e devolve: 1 na primeira, 2 na segunda seguida, e assim por diante.
 * Intenção diferente zera a contagem, porque a conversa andou.
 */
export function contaRepeticao(
  folder: string,
  chatJid: string,
  intencao: string,
): number {
  const todas = le(folder);
  const antes = todas[chatJid];
  const valida = antes && Date.now() - antes.quando <= VALIDO_MS;
  const n =
    valida && antes.ultimaIntencao === intencao
      ? (antes.repeticoes ?? 1) + 1
      : 1;
  todas[chatJid] = {
    ...antes,
    ultimaIntencao: intencao,
    repeticoes: n,
    quando: Date.now(),
  };
  grava(folder, todas);
  return n;
}

/**
 * Quando esta conversa começou. Marca na primeira vez e NÃO remarca depois:
 * remarcar a cada mensagem faria uma conversa aberta às 17h55 virar "aberta às
 * 19h" no turno seguinte, e o expediente a cortaria no meio.
 */
export function abreConversa(
  folder: string,
  chatJid: string,
  agora: number = Date.now(),
): number {
  const todas = le(folder);
  const antes = todas[chatJid];
  const valida = antes && agora - antes.quando <= VALIDO_MS;
  if (valida && antes.abertaEm !== undefined) return antes.abertaEm;
  todas[chatJid] = {
    ...(valida ? antes : {}),
    abertaEm: agora,
    quando: agora,
  };
  grava(folder, todas);
  return agora;
}

/**
 * Quando a conversa começou, se ainda está dentro da validade.
 *
 * ⚠️ `validadeMs` existe porque quem pergunta isto tem duas intenções
 * diferentes. Para preencher template, vale a validade dos slots (4h). Para o
 * expediente decidir "esta pessoa já estava falando ou acabou de chegar", o
 * prazo é mais curto e é dele (`CONVERSA_VIVA_MS`). Mesmo dado, perguntas
 * diferentes — e amarrar as duas num prazo só foi o erro de 22/10/2026.
 */
export function conversaAbertaEm(
  folder: string,
  chatJid: string,
  validadeMs: number = VALIDO_MS,
): number | undefined {
  const m = le(folder)[chatJid];
  if (!m || Date.now() - m.quando > validadeMs) return undefined;
  return m.abertaEm;
}

/** Esquece esta conversa. Usado em teste e quando o caso fecha. */
export function esqueceSlots(folder: string, chatJid: string): void {
  const todas = le(folder);
  if (!(chatJid in todas)) return;
  delete todas[chatJid];
  grava(folder, todas);
}
