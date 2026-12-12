/**
 * A Lara só fala com quem a clínica NÃO conhece.
 *
 * ⛔ POR QUÊ (Thiago, 12/12/2026). Contato com histórico quase sempre tem
 * assunto em curso — e o agente não vê o que a secretária combinou ontem. Nos
 * logs de 11/12 o motivo de escalonamento mais frequente foi literalmente
 * "resposta lacônica sem contexto anterior visível". Com contato novo não há
 * contexto a perder: as perguntas são preço, convênio, endereço, e o template
 * responde bem.
 *
 * NOVO NOS DOIS SENTIDOS, decidido por ele: nunca escreveu NESTE WhatsApp **e**
 * não tem cadastro na clínica. Só a primeira condição deixaria a Lara falar
 * com quem operou há cinco anos e nunca mandou mensagem.
 *
 * ⛔ A ARMADILHA DA ORDEM, e ela inverteria o recurso inteiro. No
 * `messages.upsert`, `captureSlaTimeline` roda na linha 563 e
 * `processaDmsEmObservacao` na 581: quando esta decisão é tomada, a mensagem
 * ATUAL já está gravada no SLA. Uma checagem ingênua veria todo mundo como
 * conhecido e a Lara NUNCA responderia a ninguém — falha silenciosa e no
 * sentido oposto ao esperado. Por isso `idAtual` é obrigatório e as linhas
 * com esse id são ignoradas.
 */

/** `55` + DDD + 8 últimos. Mesma regra do `chave()` dos scripts Python. */
export function chaveTelefone(bruto: string): string | null {
  const d = (bruto || '').replace(/\D/g, '');
  if (d.length < 10) return null;
  const comPais = d.startsWith('55') ? d : '55' + d;
  return '55' + comPais.slice(2, 4) + comPais.slice(-8);
}

/** Uma linha do `atendimento_sla.jsonl`, no que importa aqui. */
export interface LinhaSla {
  id?: string;
  jid?: string;
  phone?: string;
  direction?: string;
}

/**
 * Já houve conversa antes desta mensagem?
 *
 * ⚠️ Conta os DOIS sentidos. Se a clínica mandou um lembrete e o paciente
 * nunca respondeu, ainda assim existe relação — e a Lara não deve abrir
 * conversa como se não houvesse.
 */
export function jaConversou(
  jid: string,
  linhas: LinhaSla[],
  idAtual: string,
): boolean {
  const alvo = chaveTelefone(jid.split('@')[0] || '');
  if (!alvo) return false;
  return linhas.some(
    (l) =>
      l.id !== idAtual &&
      chaveTelefone((l.phone || l.jid || '').split('@')[0] || '') === alvo,
  );
}

/** O telefone consta no retrato de pacientes da clínica? */
export function temCadastro(jid: string, conhecidos: Set<string>): boolean {
  const k = chaveTelefone(jid.split('@')[0] || '');
  return !!k && conhecidos.has(k);
}

export interface Veredito {
  novo: boolean;
  motivo: 'novo' | 'ja-conversou' | 'tem-cadastro' | 'sem-retrato';
}

/**
 * ⚠️ SEM O RETRATO DE PACIENTES, RECUSA. Se o arquivo não existe ou está
 * vazio, `conhecidos` chega vazio e TODO contato pareceria novo — a Lara
 * passaria a falar com a base inteira. Falhar fechado aqui é a única opção
 * segura: o custo é a Lara calar, não ela falar com quem não devia.
 */
export function avaliaContato(
  jid: string,
  linhas: LinhaSla[],
  idAtual: string,
  conhecidos: Set<string>,
): Veredito {
  if (conhecidos.size === 0) return { novo: false, motivo: 'sem-retrato' };
  if (jaConversou(jid, linhas, idAtual)) {
    return { novo: false, motivo: 'ja-conversou' };
  }
  if (temCadastro(jid, conhecidos)) {
    return { novo: false, motivo: 'tem-cadastro' };
  }
  return { novo: true, motivo: 'novo' };
}
