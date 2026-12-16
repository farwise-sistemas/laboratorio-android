# Laboratório Android da equipe FarWise

Um celular Android **virtual** (emulador) que roda nos servidores do GitHub, para testar os apps
da equipe no **Chrome do Android** sem depender de celular físico nem do computador de ninguém.

## ⚠ Este repositório é PÚBLICO

Qualquer pessoa na internet vê o que está aqui: os roteiros, os registros de cada execução e os prints.
Por isso:

- só **endereços já publicados** (ex.: `https://farwise-sistemas.pages.dev/os/`);
- só **dados de demonstração** nos roteiros;
- **nunca** senha, chave de licença, token, dado de cliente ou código privado de um produto.

Por ser público, as máquinas do GitHub são **grátis e sem limite** para ele (e mais fortes:
4 processadores e 16 GB). Ele não gasta a cota de minutos de nenhuma organização.

## Como funciona

1. Alguém (normalmente o Claude) dispara o teste com **um endereço** e **um roteiro** (`cenarios/*.json`).
2. O GitHub liga um emulador Android, abre o endereço no Chrome e executa os passos do roteiro:
   tocar, digitar, apertar o **voltar do Android**, ligar o **modo avião**, recarregar, conferir textos.
3. No fim, devolve um pacote `resultados` com o `relatorio.md`, os prints (`.png`), os erros do console
   do Chrome (`erros-console.json`) e o registro do Android (`logcat-chrome.txt`). O relatório também
   aparece no resumo da execução, na aba **Actions**.

Cada execução leva alguns minutos. Não é "olhar e mexer" ao vivo: só roda o que estiver no roteiro.

## Disparar

Pela tela: aba **Actions** → **Rodar cenário no Android** → **Run workflow** → preencher o endereço e o roteiro.

Pela linha de comando (precisa de permissão de escrita neste repositório):

```
gh workflow run rodar-cenario.yml --repo farwise-sistemas/laboratorio-android -f endereco=https://farwise-sistemas.pages.dev/os/ -f cenario=cenarios/exemplo-os.json
gh run list --repo farwise-sistemas/laboratorio-android --workflow rodar-cenario.yml --limit 1
gh run download <número> --repo farwise-sistemas/laboratorio-android --name resultados --dir resultados
```

## Escrever um roteiro

Um arquivo `.json` em `cenarios/`. Veja `cenarios/exemplo-os.json`. Ações disponíveis:

| ação | o que faz | campos |
|---|---|---|
| `abrir` | abre o endereço base + caminho | `caminho` |
| `esperar_seletor` | espera um elemento aparecer | `seletor`, `ms` |
| `tocar` | toca (toque de dedo de verdade) no elemento | `seletor` |
| `tocar_texto` | toca no botão ou link com esse texto | `texto` |
| `digitar` | escreve num campo | `seletor`, `texto` |
| `conferir_texto` | confere se o texto está (ou não) na tela | `texto`, `deve_existir` |
| `avaliar` | roda um trecho de JavaScript na página e compara o resultado | `js`, `esperado` |
| `voltar` | aperta o botão voltar do Android | — |
| `modo_aviao` | liga ou desliga o modo avião | `ligado` |
| `recarregar` | recarrega a página | — |
| `print` | tira um print da tela inteira do aparelho | `nome` |
| `esperar` | pausa | `ms` |

Opções do roteiro: `falhar_com_erro_no_console` (falha se o Chrome registrar erro) e
`responder_dialogos` (aceita sozinho as janelas de confirmação do navegador).

Quando um passo falha, o laboratório tira um print automático e para ali.

## Regras para quem mexe aqui

- Toda ação de terceiros no workflow é fixada pelo SHA completo (não pela etiqueta), porque o repositório é público.
- O workflow só tem permissão de **leitura**; as entradas do formulário passam por variável de ambiente e são conferidas antes de rodar.
- Script sem dependência externa: só Node 22 (`scripts/rodar-cenario.mjs`).
- Credencial de quem dispara fica no computador da pessoa (arquivo local ignorado pelo Git), nunca aqui.
