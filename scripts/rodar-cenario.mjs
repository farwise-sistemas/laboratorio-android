#!/usr/bin/env node
// Roda um cenário (cenarios/*.json) no Chrome do emulador Android e grava prints, erros e relatório.
// Especificação e uso: README.md. Primeiro rascunho: Codex (16/12/2026); revisado pelo Claude.
import { spawnSync } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pausa } from 'node:timers/promises';

const {
  ENDERECO,
  CENARIO = 'cenarios/exemplo-os.json',
  SAIDA = 'resultados',
  GITHUB_STEP_SUMMARY
} = process.env;

const inicio = new Date().toISOString();
const limite = performance.now() + 900_000;
const pacote = 'com.android.chrome';
const registros = [];
const linhas = [];

let cenario;
let endereco;
let conexao;
let erroDialogo;
let modelo = '?';
let android = '?';
let chrome = '?';

class Ambiente extends Error {}

// Última proteção contra operações que não terminam.
const vigia = setTimeout(() => {
  console.error('Tempo total de 15 minutos esgotado.');
  process.exit(2);
}, 900_000);

function restante(fim) {
  const ms = Math.floor(Math.min(fim, limite) - performance.now());

  if (ms < 1) {
    throw new Ambiente('Tempo disponível esgotado.');
  }

  return ms;
}

async function comPrazo(promessa, ms, mensagem, Tipo = Error) {
  let timer;

  try {
    return await Promise.race([
      promessa,
      new Promise((_, rejeitar) => {
        timer = setTimeout(() => rejeitar(new Tipo(mensagem)), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// O adb recebe argumentos separados, sem passar pelo shell do computador.
function adb(args, binario = false) {
  const r = spawnSync('adb', args, {
    timeout: Math.min(20_000, restante(limite)),
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024
  });

  if (r.error || r.status !== 0) {
    throw new Error(
      'Falha no adb (' + args[0] + '): ' +
      (r.error?.message || r.stderr?.toString().trim() || 'código ' + r.status)
    );
  }

  return binario ? r.stdout : r.stdout.toString().trim();
}

function validar() {
  if (!/^https?:\/\//.test(ENDERECO || '')) {
    throw new Ambiente('ENDERECO inválido.');
  }

  endereco = new URL(ENDERECO).href;

  if (
    !cenario ||
    typeof cenario.nome !== 'string' ||
    !cenario.nome.trim() ||
    !Array.isArray(cenario.passos) ||
    !cenario.passos.length
  ) {
    throw new Ambiente('O cenário precisa de nome e passos.');
  }

  for (const chave of ['responder_dialogos', 'falhar_com_erro_no_console']) {
    if (chave in cenario && typeof cenario[chave] !== 'boolean') {
      throw new Ambiente('Opção inválida: ' + chave);
    }
  }

  for (const [i, p] of cenario.passos.entries()) {
    const invalido = campo => {
      throw new Ambiente('Passo ' + (i + 1) + ': campo inválido: ' + campo);
    };

    if (!p || typeof p.acao !== 'string' || !p.acao.trim()) {
      invalido('acao');
    }

    const a = p.acao;

    const exigir = campo => {
      if (typeof p[campo] !== 'string' || !p[campo].trim()) {
        invalido(campo);
      }
    };

    if (['esperar_seletor', 'tocar', 'digitar'].includes(a)) {
      exigir('seletor');
    }

    if (
      ['tocar_texto', 'digitar', 'conferir_texto'].includes(a) &&
      typeof p.texto !== 'string'
    ) {
      invalido('texto');
    }

    if (a === 'abrir') {
      if (typeof p.caminho !== 'string') {
        invalido('caminho');
      }

      if (!['http:', 'https:'].includes(new URL(p.caminho, endereco).protocol)) {
        invalido('caminho');
      }
    }

    if (a === 'avaliar') {
      exigir('js');
    }

    if (a === 'print') {
      exigir('nome');

      // Impede que o nome da captura saia da pasta de resultados.
      if (/[\\/\x00-\x1f]/.test(p.nome)) {
        invalido('nome');
      }
    }

    if (a === 'modo_aviao' && typeof p.ligado !== 'boolean') {
      invalido('ligado');
    }

    if (
      a === 'conferir_texto' &&
      'deve_existir' in p &&
      typeof p.deve_existir !== 'boolean'
    ) {
      invalido('deve_existir');
    }

    if (a === 'esperar' || (a === 'esperar_seletor' && 'ms' in p)) {
      if (!Number.isSafeInteger(p.ms) || p.ms < 0 || p.ms > 900_000) {
        invalido('ms');
      }
    }

    // Todos começam pendentes para preservar os passos após uma falha.
    linhas.push({
      numero: String(i + 1).padStart(2, '0'),
      passo: p,
      estado: '⏭',
      tempo: 0,
      mensagem: 'Não executado'
    });
  }
}

function preparar() {
  if (!adb(['shell', 'pm', 'path', pacote])) {
    throw new Ambiente(
      'Chrome ausente. Troque a imagem do emulador para target: google_apis_playstore.'
    );
  }

  modelo = adb(['shell', 'getprop', 'ro.product.model']);
  android = adb(['shell', 'getprop', 'ro.build.version.release']);

  chrome = adb(['shell', 'dumpsys', 'package', pacote])
    .match(/versionName=(\S+)/)?.[1] || '?';

  adb([
    'shell',
    "echo '_ --disable-fre --no-default-browser-check --no-first-run --disable-fre' > /data/local/tmp/chrome-command-line"
  ]);

  adb(['shell', 'am', 'set-debug-app', '--persistent', pacote]);

  // Tira da frente o que não é do app e sujaria os prints (visto no 1º teste, 16/12/2026):
  // o aviso "Pixel Launcher isn't responding" do primeiro arranque e o convite de
  // notificações do Chrome. Falhar aqui não impede o teste.
  for (const extra of [
    ['shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1'],
    ['shell', 'pm', 'grant', pacote, 'android.permission.POST_NOTIFICATIONS'],
    ['shell', 'am', 'broadcast', '-a', 'android.intent.action.CLOSE_SYSTEM_DIALOGS']
  ]) {
    try {
      adb(extra);
    } catch (e) {
      console.warn('Aviso (não impede o teste): ' + e.message);
    }
  }
  adb(['shell', 'am', 'force-stop', pacote]);

  // O próprio adb repassa os argumentos ao shell do Android.
  const url = "'" + endereco.replaceAll("'", "'\\''") + "'";

  adb([
    'shell',
    'am',
    'start',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    url,
    '-p',
    pacote
  ]);

  adb(['forward', 'tcp:9222', 'localabstract:chrome_devtools_remote']);
}

function registrar(c, metodo, dados) {
  let mensagem;
  let erro = false;

  switch (metodo) {
    case 'Runtime.consoleAPICalled':
      if (!['error', 'warning'].includes(dados.type)) {
        return;
      }

      erro = dados.type === 'error';

      mensagem = dados.args
        .map(x => x.value ?? x.description ?? x.type)
        .join(' ');

      break;

    case 'Runtime.exceptionThrown':
      erro = true;

      mensagem =
        dados.exceptionDetails.exception?.description ??
        dados.exceptionDetails.text;

      break;

    case 'Log.entryAdded':
      if (dados.entry.level !== 'error') {
        return;
      }

      erro = true;
      mensagem = dados.entry.text;

      break;

    case 'Network.loadingFailed':
      mensagem = dados.errorText;

      break;

    case 'Page.javascriptDialogOpening':
      mensagem = dados.message;

      // Responder imediatamente evita bloquear o comando que abriu o diálogo.
      c.enviar('Page.handleJavaScriptDialog', {
        accept: cenario.responder_dialogos ?? true
      }).catch(e => {
        erroDialogo = e;
      });

      break;

    default:
      return;
  }

  registros.push({
    hora: new Date().toISOString(),
    metodo,
    mensagem,
    erro,
    dados
  });
}

function criarConexao(url) {
  const ws = new WebSocket(url);
  const pendentes = new Map();

  let id = 0;
  let encerrada = false;
  let carregar;

  function fechar() {
    if (encerrada) {
      return;
    }

    encerrada = true;

    for (const p of pendentes.values()) {
      p.rejeitar(new Ambiente('DevTools desconectado.'));
    }

    pendentes.clear();
    carregar?.(false);
    ws.close();
  }

  const aberta = new Promise((resolver, rejeitar) => {
    ws.onopen = () => resolver();

    ws.onerror = ws.onclose = () => {
      rejeitar(new Ambiente('Conexão com DevTools interrompida.'));
      fechar();
    };
  });

  function ativa() {
    return !encerrada && ws.readyState === WebSocket.OPEN;
  }

  async function enviar(method, params = {}) {
    if (!ativa()) {
      throw new Ambiente('DevTools desconectado.');
    }

    const chave = ++id;

    try {
      return await comPrazo(
        new Promise((resolver, rejeitar) => {
          pendentes.set(chave, { resolver, rejeitar });

          ws.send(JSON.stringify({
            id: chave,
            method,
            params
          }));
        }),
        30_000,
        'Sem resposta para ' + method
      );
    } finally {
      pendentes.delete(chave);
    }
  }

  async function navegar(metodo, params) {
    // O evento pode chegar antes da resposta ao comando.
    const carga = new Promise(resolver => {
      carregar = resolver;
    });

    try {
      const resposta = await enviar(metodo, params);

      if (resposta.errorText) {
        throw new Error('Falha ao abrir: ' + resposta.errorText);
      }

      if (!await carga) {
        throw new Ambiente('DevTools caiu durante a carga.');
      }
    } finally {
      carregar = undefined;
    }
  }

  const c = {
    aberta,
    ativa,
    enviar,
    fechar,
    navegar
  };

  ws.onmessage = evento => {
    if (encerrada) {
      return;
    }

    const m = JSON.parse(evento.data);

    if (m.id) {
      const p = pendentes.get(m.id);

      if (m.error) {
        p?.rejeitar(new Error(m.error.message));
      } else {
        p?.resolver(m.result);
      }
    } else if (m.method === 'Page.loadEventFired') {
      carregar?.(true);
    } else {
      registrar(c, m.method, m.params);
    }
  };

  return c;
}

async function conectar() {
  if (conexao?.ativa()) {
    return;
  }

  conexao?.fechar();

  const fim = performance.now() + 90_000;
  let motivo = 'nenhuma página encontrada';

  while (performance.now() < fim) {
    let c;

    try {
      const r = await fetch('http://127.0.0.1:9222/json/list', {
        signal: AbortSignal.timeout(Math.min(3000, restante(fim)))
      });

      const paginas = (await r.json()).filter(
        t => t.type === 'page' && t.webSocketDebuggerUrl
      );

      const alvo = paginas.find(t => t.url === endereco) ?? paginas[0];

      if (!alvo) {
        throw new Error('Nenhuma página disponível.');
      }

      c = criarConexao(alvo.webSocketDebuggerUrl);

      await comPrazo(
        c.aberta,
        Math.min(5000, restante(fim)),
        'Conexão demorou demais.'
      );

      await comPrazo(
        Promise.all(
          ['Page', 'Runtime', 'Log', 'Network']
            .map(d => c.enviar(d + '.enable'))
        ),
        restante(fim),
        'Falha ao ativar DevTools.'
      );

      if (!c.ativa()) {
        throw new Error('Página desconectada.');
      }

      conexao = c;
      return;
    } catch (e) {
      c?.fechar();
      motivo = e.message;

      await pausa(Math.min(500, Math.max(0, fim - performance.now())));
    }
  }

  throw new Ambiente('DevTools indisponível após 90 s: ' + motivo);
}

// Esta função roda na página. Os dados entram como JSON, sem interpolação de código.
async function naPagina(p) {
  function visivel(el) {
    if (!el) {
      return false;
    }

    const r = el.getBoundingClientRect();

    return r.width > 0 &&
      r.height > 0 &&
      el.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true
      });
  }

  function porTexto() {
    const clicavel =
      'button,a,[role=button],label,summary,input[type=button],input[type=submit]';

    let parcial;

    for (const el of document.querySelectorAll('body *')) {
      const alvo = el.closest(clicavel);

      if (
        !alvo ||
        alvo.matches(':disabled,[aria-disabled="true"]') ||
        !visivel(el) ||
        !visivel(alvo)
      ) {
        continue;
      }

      const textos = [
        el.innerText,
        el.getAttribute('aria-label'),
        el.matches('input[type=button],input[type=submit]') ? el.value : null
      ]
        .filter(Boolean)
        .map(t => t.trim());

      // Uma igualdade posterior tem prioridade sobre a primeira correspondência parcial.
      if (textos.includes(p.texto)) {
        return alvo;
      }

      if (!parcial && textos.some(t => t.includes(p.texto))) {
        parcial = alvo;
      }
    }

    return parcial;
  }

  if (p.acao === 'conferir_texto') {
    return document.body.innerText.includes(p.texto);
  }

  // Vários elementos podem casar (ex.: o mesmo link no menu escondido e na tela):
  // vale o primeiro VISÍVEL; sem nenhum visível, o primeiro, para a mensagem de erro.
  const el = p.acao === 'tocar_texto'
    ? porTexto()
    : [...document.querySelectorAll(p.seletor)].find(visivel) ??
      document.querySelector(p.seletor);

  if (p.acao === 'esperar_seletor') {
    return visivel(el);
  }

  if (!el) {
    throw new Error('Elemento não encontrado.');
  }

  if (p.acao === 'digitar') {
    el.focus();

    if (document.activeElement !== el) {
      throw new Error('Não foi possível focar o campo.');
    }

    return true;
  }

  el.scrollIntoView({
    block: 'center',
    behavior: 'instant'
  });

  if (!visivel(el)) {
    throw new Error('Elemento invisível.');
  }

  // Espera a tela se acomodar depois de rolar (dois quadros): sem isso o toque
  // pode cair no lugar antigo do elemento (3º teste, 16/12/2026; análise do Codex).
  await new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  );

  // Link que quebra em várias linhas: o centro do retângulo inteiro cai no espaço entre
  // as linhas (4º teste, 16/12/2026: «Centro bloqueado: DIV.cartao»). Um dedo toca nas
  // letras, então vale o centro da PRIMEIRA linha.
  const linhas = [...el.getClientRects()].filter(q => q.width > 0 && q.height > 0);
  const r = linhas[0] ?? el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const atingido = document.elementFromPoint(x, y);

  // Confere que o ponto do toque cai mesmo no elemento, e diz o que está por cima se não cair.
  if (!el.isConnected || !el.contains(atingido)) {
    throw new Error(
      'Centro bloqueado: ' + (atingido?.tagName ?? 'nada') +
      (atingido?.className ? '.' + String(atingido.className).trim().replace(/\s+/g, '.') : '') +
      ' em ' + Math.round(x) + ',' + Math.round(y)
    );
  }

  const v = window.visualViewport;

  return {
    x: x - (v?.offsetLeft ?? 0),
    y: y - (v?.offsetTop ?? 0)
  };
}

async function avaliar(expression) {
  const r = await conexao.enviar('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });

  const ex = r.exceptionDetails;

  if (ex) {
    throw new Error(ex.exception?.description ?? ex.text);
  }

  return r.result.unserializableValue ?? r.result.value;
}

async function print(numero, nome) {
  const arquivo = numero + '-' + nome + '.png';

  // A captura do Android inclui barras do sistema e diálogos nativos.
  const png = adb(['exec-out', 'screencap', '-p'], true);

  if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
    throw new Error('Captura PNG inválida.');
  }

  await writeFile(join(SAIDA, arquivo), png);

  return arquivo;
}

async function executar(p, numero, sinal) {
  const consultar = () => avaliar(
    '(' + naPagina.toString() + ')(' + JSON.stringify(p) + ')'
  );

  switch (p.acao) {
    case 'abrir':
      return conexao.navegar('Page.navigate', {
        url: new URL(p.caminho, endereco).href
      });

    case 'recarregar':
      return conexao.navegar('Page.reload', {});

    case 'esperar_seletor':
      while (!await consultar()) {
        await pausa(200, undefined, { signal: sinal });
      }

      return;

    case 'tocar':
    case 'tocar_texto': {
      const ponto = await consultar();

      // Toque de dedo simulado pelo próprio Chrome: gera touchstart/touchend e o clique,
      // como um dedo de verdade (o touchStart/touchEnd cru nem sempre vira clique).
      await conexao.enviar('Input.synthesizeTapGesture', {
        x: ponto.x,
        y: ponto.y,
        gestureSourceType: 'touch'
      });

      return;
    }

    case 'digitar':
      await consultar();

      await conexao.enviar('Input.insertText', {
        text: p.texto
      });

      return;

    case 'conferir_texto':
      if (await consultar() !== (p.deve_existir ?? true)) {
        throw new Error(
          p.deve_existir === false
            ? 'Texto inesperado presente.'
            : 'Texto ausente.'
        );
      }

      return;

    case 'voltar':
      adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
      return;

    case 'modo_aviao':
      adb([
        'shell',
        'cmd',
        'connectivity',
        'airplane-mode',
        p.ligado ? 'enable' : 'disable'
      ]);

      await pausa(3000);
      return;

    case 'avaliar': {
      const valor = String(await avaliar(p.js));

      if ('esperado' in p && !(valor === String(p.esperado))) {
        throw new Error(
          'Esperado ' + String(p.esperado) + ', recebido ' + valor
        );
      }

      return 'Resultado: ' + valor;
    }

    case 'print':
      return print(numero, p.nome);

    case 'esperar':
      await pausa(p.ms);
      return;

    default:
      throw new Error('Ação desconhecida: ' + p.acao);
  }
}

async function rodar(linha) {
  const p = linha.passo;
  const inicioPasso = performance.now();
  const controle = new AbortController();

  try {
    // A aba pode ter sido substituída pelo botão voltar ou por uma navegação.
    await conectar();

    if (erroDialogo) {
      throw erroDialogo;
    }

    const ms = p.acao === 'esperar_seletor'
      ? (p.ms ?? 10_000)
      : p.acao === 'esperar'
        ? p.ms + 1000
        : 30_000;

    const resultado = await comPrazo(
      executar(p, linha.numero, controle.signal),
      ms,
      'Tempo esgotado em ' + p.acao + ' (' + ms + ' ms).'
    );

    if (erroDialogo) {
      throw erroDialogo;
    }

    linha.mensagem = resultado ?? 'OK';
    linha.estado = '✅';
  } catch (e) {
    controle.abort();

    linha.estado = '❌';
    linha.mensagem = e.message;

    try {
      linha.mensagem += ' | ' + await comPrazo(
        print(linha.numero, 'falha'),
        25_000,
        'Tempo esgotado na captura.'
      );
    } catch (falha) {
      // A falha da captura não deve esconder o erro original.
      linha.mensagem += ' | Falha na captura: ' + falha.message;
    }

    throw e;
  } finally {
    linha.tempo = Math.round(performance.now() - inicioPasso);
  }
}

// Preserva a estrutura da tabela mesmo com mensagens multilinha.
function limpar(valor) {
  return String(valor)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('|', '&#124;')
    .replace(/[\r\n]+/g, ' ');
}

function alvo(p) {
  if (p.acao === 'abrir') {
    return new URL(p.caminho, endereco).href;
  }

  if (p.acao === 'modo_aviao') {
    return p.ligado ? 'Ligar' : 'Desligar';
  }

  return p.seletor ?? p.texto ?? p.nome ?? p.js ?? p.ms ?? '';
}

function relatorio(codigo, motivo) {
  const erros = registros.filter(r => r.erro);

  const texto = [
    '# ' + limpar(cenario?.nome || 'Cenário Android'),
    '',
    '- Endereço: ' + limpar(endereco ?? ENDERECO ?? 'Ausente'),
    '- Início (UTC): ' + inicio,
    '- Modelo: ' + limpar(modelo),
    '- Android: ' + limpar(android),
    '- Chrome: ' + limpar(chrome),
    '',
    '| Nº | Ação | Alvo | Estado | Tempo (ms) | Mensagem |',
    '|---:|---|---|:---:|---:|---|'
  ];

  for (const l of linhas) {
    texto.push(
      '| ' +
      [
        l.numero,
        l.passo.acao,
        alvo(l.passo),
        l.estado,
        l.tempo,
        l.mensagem
      ].map(limpar).join(' | ') +
      ' |'
    );
  }

  texto.push('', '## Erros do console', '');

  if (!erros.length) {
    texto.push('Nenhum erro registrado.');
  }

  for (const r of erros) {
    texto.push('- ' + r.metodo + ' — ' + limpar(r.mensagem));
  }

  texto.push(
    '',
    '## Veredito',
    '',
    ['✅ Aprovado', '❌ Reprovado', '❌ Problema de ambiente'][codigo],
    '',
    limpar(motivo),
    ''
  );

  return texto.join('\n');
}

async function principal() {
  let codigo = 0;
  let motivo = '';

  function problema(e) {
    codigo = 2;
    motivo += (motivo ? ' | ' : '') + e.message;
    console.error(e.message);
  }

  try {
    await mkdir(SAIDA, { recursive: true });

    cenario = JSON.parse(await readFile(CENARIO, 'utf8'));

    validar();
    preparar();

    await conectar();

    for (const linha of linhas) {
      try {
        await rodar(linha);
      } catch (e) {
        codigo = e instanceof Ambiente ? 2 : 1;
        motivo = 'Passo ' + linha.numero + ': ' + e.message;

        break;
      }
    }

    if (
      !codigo &&
      cenario.falhar_com_erro_no_console &&
      registros.some(r => r.erro)
    ) {
      codigo = 1;
      motivo = 'O console registrou erros.';
    }
  } catch (e) {
    problema(e);
  } finally {
    conexao?.fechar();
  }

  // Tenta preservar os demais resultados se uma gravação falhar.
  async function salvar(nome, conteudo) {
    try {
      await writeFile(join(SAIDA, nome), conteudo);
    } catch (e) {
      problema(e);
    }
  }

  await salvar(
    'erros-console.json',
    JSON.stringify(registros, null, 2) + '\n'
  );

  let log = '';

  try {
    log = adb(['logcat', '-d'])
      .split(/\r?\n/)
      .filter(l => /chromium/i.test(l))
      .join('\n');
  } catch (e) {
    problema(e);
  }

  await salvar('logcat-chrome.txt', log);

  if (GITHUB_STEP_SUMMARY) {
    try {
      await appendFile(GITHUB_STEP_SUMMARY, relatorio(codigo, motivo));
    } catch (e) {
      problema(e);
    }
  }

  await salvar('relatorio.md', relatorio(codigo, motivo));

  console.log(relatorio(codigo, motivo));

  return codigo;
}

try {
  process.exitCode = await principal();
} catch (e) {
  console.error('Falha de ambiente:', e.message);
  process.exitCode = 2;
} finally {
  vigia.unref();
}
