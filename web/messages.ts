const en = {
  offline: 'Your computer is disconnected. Reconnect to use the project.',
  title: 'Novel Theater',
  refresh: 'Refresh library',
  novels: 'Imported novels',
  chapters: 'Chapters',
  cast: 'Cast',
  extract: 'Extract cast with AI',
  extractHelp:
    'Extracting the cast sends an excerpt to the text model selected for Shinsekai. A cloud model may incur charges.',
  more: 'More',
  back: 'Back to novels',
  none: 'Open Shinsekai on your computer and allow remote access in Home.',
  empty: 'This project has no imported novels. Import a novel in the desktop app.',
  working: 'Working…',
  chooseModel: 'Choose model',
  castFailed: 'Could not extract characters. Check the selected model and try again.',
  failed: 'The project could not complete this operation.',
  unavailable: 'The desktop project is offline or remote access has not been granted.',
  notFound: 'This novel is no longer in the desktop project. Refresh the library to sync.',
  noCast: 'No cast members were identified.',
  account: 'Account',
};
type Messages = Record<keyof typeof en, string>;
const zh: Messages = {
  offline: '电脑已断开连接。重新连接后可以继续使用项目。',
  title: '小说剧场',
  refresh: '刷新小说库',
  novels: '已导入的小说',
  chapters: '章节',
  cast: '角色',
  extract: 'AI 提取主要角色',
  extractHelp: '提取时，项目将把正文节选交给此应用配置的文本模型。使用云端模型可能产生费用。',
  more: '加载更多',
  back: '返回小说库',
  none: '请在电脑上打开 Shinsekai，并在 Home 中允许远程访问。',
  empty: '项目中还没有小说。请先在桌面端导入。',
  working: '处理中…',
  chooseModel: '选择模型',
  castFailed: '角色提取失败，请检查所选模型后重试。',
  failed: '项目未能完成此操作。',
  unavailable: '桌面端项目当前离线，或尚未允许远程访问。',
  notFound: '桌面端项目中已找不到这部小说，请刷新小说库。',
  noCast: '没有识别出角色。',
  account: '账号',
};
const ja: Messages = {
  offline: 'パソコンが切断されました。再接続してプロジェクトを使用してください。',
  title: '小説劇場',
  refresh: 'ライブラリを更新',
  novels: '読み込み済みの小説',
  chapters: '章',
  cast: '登場人物',
  extract: 'AI で登場人物を抽出',
  extractHelp:
    '本文の抜粋をこのアプリで設定したテキストモデルに送信します。クラウドモデルには利用料金が発生する場合があります。',
  more: 'さらに表示',
  back: '小説一覧へ',
  none: 'パソコンで Shinsekai を開き、Home でリモートアクセスを許可してください。',
  empty: 'このプロジェクトに小説がありません。デスクトップアプリから読み込んでください。',
  working: '処理中…',
  chooseModel: 'モデルを選択',
  castFailed: '登場人物を抽出できませんでした。選択したモデルを確認し、もう一度お試しください。',
  failed: 'プロジェクトで操作を完了できませんでした。',
  unavailable: 'デスクトッププロジェクトがオフラインか、リモートアクセスが許可されていません。',
  notFound: 'この小説はデスクトッププロジェクトに見つかりません。ライブラリを更新してください。',
  noCast: '登場人物を特定できませんでした。',
  account: 'アカウント',
};
export function libraryLocale(language: string) {
  const primary = language.split('-')[0].toLowerCase();
  if (primary === 'zh') return { lang: 'zh-CN', messages: zh };
  if (primary === 'ja') return { lang: 'ja', messages: ja };
  return { lang: 'en', messages: en };
}

export const { messages, lang } = libraryLocale(navigator.language);
