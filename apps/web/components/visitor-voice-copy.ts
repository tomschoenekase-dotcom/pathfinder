import type { SupportedChatLanguage } from '@pathfinder/contracts/chat-languages'

/**
 * Everything the voice conversation shows or announces, in the visitor's chosen language. The
 * conversation itself already runs in that language, so its controls, captions and errors must too.
 */

export type VoiceErrorKey =
  | 'denied'
  | 'unsupported'
  | 'timeout'
  | 'connect'
  | 'busy'
  | 'provider'
  | 'network'
  | 'microphone'

export type VoiceStatusKey = 'requesting' | 'connecting' | 'listening' | 'thinking' | 'speaking'

export type VisitorVoiceCopy = {
  start: string
  end: string
  retry: string
  talk: string
  endShort: string
  retryShort: string
  /** The feature's name: the idle status and the settings switch. */
  title: string
  unavailable: string
  status: Record<VoiceStatusKey, string>
  hintIdle: string
  hintError: string
  hintActive: string
  settingsHint: string
  guide: string
  lineInterrupted: string
  captionFinalizing: string
  captionInProgress: string
  bannerFinalizing: string
  bannerInProgress: string
  liveCaption: string
  captionText: string
  captionUpdates: string
  announceStarted: string
  announceInterrupted: string
  errors: Record<VoiceErrorKey, string>
}

const VOICE_COPY: Record<SupportedChatLanguage, VisitorVoiceCopy> = {
  English: {
    start: 'Start voice conversation',
    end: 'End voice conversation',
    retry: 'Try voice conversation again',
    talk: 'Talk',
    endShort: 'End voice',
    retryShort: 'Try voice again',
    title: 'Voice conversation',
    unavailable: 'Voice unavailable',
    status: {
      requesting: 'Requesting…',
      connecting: 'Connecting…',
      listening: 'Listening…',
      thinking: 'Thinking…',
      speaking: 'Speaking…',
    },
    hintIdle: 'Your browser asks before microphone access. You can stop or continue in text.',
    hintError: 'Voice stopped safely. Text chat is still available.',
    hintActive: 'You can interrupt naturally or switch back to text.',
    settingsHint: 'Use your microphone for a spoken conversation. Text chat stays available.',
    guide: 'Guide',
    lineInterrupted: '(interrupted)',
    captionFinalizing: '(interrupted; finalizing)',
    captionInProgress: '(caption in progress)',
    bannerFinalizing: 'Interrupted; finalizing',
    bannerInProgress: 'Caption in progress',
    liveCaption: 'Live voice caption',
    captionText: 'Caption text',
    captionUpdates: 'Voice caption updates',
    announceStarted: 'Voice caption started.',
    announceInterrupted: 'Voice response interrupted. Finalizing caption.',
    errors: {
      denied:
        'Microphone access was denied. You can continue in text or change browser permission and try again.',
      unsupported: 'Voice is not supported in this browser. You can continue in text.',
      timeout:
        'The microphone request took too long. Continue in text, check your browser permission, or try voice again.',
      connect: 'Voice could not connect. You can continue in text or try again.',
      busy: 'Voice is busy or has reached this venue’s limit. Continue in text and try again later.',
      provider: 'The voice connection reported an error. Continue in text or try again.',
      network: 'The voice network connection was lost. Continue in text or try voice again.',
      microphone:
        'The microphone stopped. Continue in text or reconnect voice after checking the device.',
    },
  },
  Español: {
    start: 'Iniciar conversación por voz',
    end: 'Terminar conversación por voz',
    retry: 'Volver a intentar la conversación por voz',
    talk: 'Hablar',
    endShort: 'Terminar voz',
    retryShort: 'Reintentar voz',
    title: 'Conversación por voz',
    unavailable: 'Voz no disponible',
    status: {
      requesting: 'Solicitando…',
      connecting: 'Conectando…',
      listening: 'Escuchando…',
      thinking: 'Pensando…',
      speaking: 'Hablando…',
    },
    hintIdle:
      'Tu navegador pedirá permiso para usar el micrófono. Puedes parar o seguir por texto.',
    hintError: 'La voz se detuvo de forma segura. El chat de texto sigue disponible.',
    hintActive: 'Puedes interrumpir con naturalidad o volver al texto.',
    settingsHint: 'Usa tu micrófono para conversar hablando. El chat de texto sigue disponible.',
    guide: 'Guía',
    lineInterrupted: '(interrumpido)',
    captionFinalizing: '(interrumpido; finalizando)',
    captionInProgress: '(subtítulo en curso)',
    bannerFinalizing: 'Interrumpido; finalizando',
    bannerInProgress: 'Subtítulo en curso',
    liveCaption: 'Subtítulo de voz en directo',
    captionText: 'Texto del subtítulo',
    captionUpdates: 'Actualizaciones del subtítulo de voz',
    announceStarted: 'Subtítulo de voz iniciado.',
    announceInterrupted: 'Respuesta de voz interrumpida. Finalizando el subtítulo.',
    errors: {
      denied:
        'Se denegó el acceso al micrófono. Puedes seguir por texto o cambiar el permiso del navegador e intentarlo de nuevo.',
      unsupported: 'Este navegador no admite la voz. Puedes seguir por texto.',
      timeout:
        'La solicitud del micrófono tardó demasiado. Sigue por texto, revisa el permiso del navegador o vuelve a intentar la voz.',
      connect: 'No se pudo conectar la voz. Puedes seguir por texto o intentarlo de nuevo.',
      busy: 'La voz está ocupada o alcanzó el límite de este lugar. Sigue por texto e inténtalo más tarde.',
      provider: 'La conexión de voz informó de un error. Sigue por texto o inténtalo de nuevo.',
      network:
        'Se perdió la conexión de red de la voz. Sigue por texto o vuelve a intentar la voz.',
      microphone:
        'El micrófono se detuvo. Sigue por texto o vuelve a conectar la voz después de revisar el dispositivo.',
    },
  },
  Français: {
    start: 'Démarrer la conversation vocale',
    end: 'Terminer la conversation vocale',
    retry: 'Réessayer la conversation vocale',
    talk: 'Parler',
    endShort: 'Arrêter la voix',
    retryShort: 'Réessayer la voix',
    title: 'Conversation vocale',
    unavailable: 'Voix indisponible',
    status: {
      requesting: 'Autorisation…',
      connecting: 'Connexion…',
      listening: 'Écoute…',
      thinking: 'Réflexion…',
      speaking: 'En train de parler…',
    },
    hintIdle:
      'Votre navigateur demandera l’accès au micro. Vous pouvez arrêter ou continuer par écrit.',
    hintError: 'La voix s’est arrêtée sans problème. Le chat écrit reste disponible.',
    hintActive: 'Vous pouvez interrompre naturellement ou revenir à l’écrit.',
    settingsHint:
      'Utilisez votre micro pour une conversation parlée. Le chat écrit reste disponible.',
    guide: 'Guide',
    lineInterrupted: '(interrompu)',
    captionFinalizing: '(interrompu ; finalisation)',
    captionInProgress: '(sous-titre en cours)',
    bannerFinalizing: 'Interrompu ; finalisation',
    bannerInProgress: 'Sous-titre en cours',
    liveCaption: 'Sous-titre vocal en direct',
    captionText: 'Texte du sous-titre',
    captionUpdates: 'Mises à jour du sous-titre vocal',
    announceStarted: 'Sous-titre vocal démarré.',
    announceInterrupted: 'Réponse vocale interrompue. Finalisation du sous-titre.',
    errors: {
      denied:
        'L’accès au micro a été refusé. Vous pouvez continuer par écrit ou modifier l’autorisation du navigateur et réessayer.',
      unsupported: 'Ce navigateur ne prend pas en charge la voix. Vous pouvez continuer par écrit.',
      timeout:
        'La demande d’accès au micro a pris trop de temps. Continuez par écrit, vérifiez l’autorisation du navigateur ou réessayez la voix.',
      connect: 'La voix n’a pas pu se connecter. Vous pouvez continuer par écrit ou réessayer.',
      busy: 'La voix est occupée ou a atteint la limite de ce lieu. Continuez par écrit et réessayez plus tard.',
      provider: 'La connexion vocale a signalé une erreur. Continuez par écrit ou réessayez.',
      network:
        'La connexion réseau de la voix a été perdue. Continuez par écrit ou réessayez la voix.',
      microphone:
        'Le micro s’est arrêté. Continuez par écrit ou reconnectez la voix après avoir vérifié l’appareil.',
    },
  },
  Deutsch: {
    start: 'Sprachgespräch starten',
    end: 'Sprachgespräch beenden',
    retry: 'Sprachgespräch erneut versuchen',
    talk: 'Sprechen',
    endShort: 'Sprache beenden',
    retryShort: 'Sprache erneut versuchen',
    title: 'Sprachgespräch',
    unavailable: 'Sprache nicht verfügbar',
    status: {
      requesting: 'Anfrage…',
      connecting: 'Verbindung…',
      listening: 'Hört zu…',
      thinking: 'Denkt nach…',
      speaking: 'Spricht…',
    },
    hintIdle:
      'Ihr Browser fragt vor dem Mikrofonzugriff nach. Sie können aufhören oder per Text weitermachen.',
    hintError: 'Die Sprachfunktion wurde sicher beendet. Der Text-Chat ist weiterhin verfügbar.',
    hintActive: 'Sie können ganz natürlich unterbrechen oder zum Text zurückwechseln.',
    settingsHint:
      'Nutzen Sie Ihr Mikrofon für ein gesprochenes Gespräch. Der Text-Chat bleibt verfügbar.',
    guide: 'Guide',
    lineInterrupted: '(unterbrochen)',
    captionFinalizing: '(unterbrochen; wird abgeschlossen)',
    captionInProgress: '(Untertitel läuft)',
    bannerFinalizing: 'Unterbrochen; wird abgeschlossen',
    bannerInProgress: 'Untertitel läuft',
    liveCaption: 'Live-Untertitel der Sprache',
    captionText: 'Untertiteltext',
    captionUpdates: 'Aktualisierungen der Sprachuntertitel',
    announceStarted: 'Sprachuntertitel gestartet.',
    announceInterrupted: 'Sprachantwort unterbrochen. Untertitel wird abgeschlossen.',
    errors: {
      denied:
        'Der Mikrofonzugriff wurde verweigert. Sie können per Text weitermachen oder die Browserberechtigung ändern und es erneut versuchen.',
      unsupported:
        'Dieser Browser unterstützt keine Sprachfunktion. Sie können per Text weitermachen.',
      timeout:
        'Die Mikrofonanfrage hat zu lange gedauert. Machen Sie per Text weiter, prüfen Sie die Browserberechtigung oder versuchen Sie es erneut.',
      connect:
        'Die Sprachverbindung konnte nicht hergestellt werden. Sie können per Text weitermachen oder es erneut versuchen.',
      busy: 'Die Sprachfunktion ist ausgelastet oder hat das Limit dieses Ortes erreicht. Machen Sie per Text weiter und versuchen Sie es später erneut.',
      provider:
        'Die Sprachverbindung hat einen Fehler gemeldet. Machen Sie per Text weiter oder versuchen Sie es erneut.',
      network:
        'Die Netzwerkverbindung für die Sprache wurde unterbrochen. Machen Sie per Text weiter oder versuchen Sie es erneut.',
      microphone:
        'Das Mikrofon wurde beendet. Machen Sie per Text weiter oder verbinden Sie die Sprache erneut, nachdem Sie das Gerät geprüft haben.',
    },
  },
  Italiano: {
    start: 'Avvia conversazione vocale',
    end: 'Termina conversazione vocale',
    retry: 'Riprova la conversazione vocale',
    talk: 'Parla',
    endShort: 'Termina voce',
    retryShort: 'Riprova voce',
    title: 'Conversazione vocale',
    unavailable: 'Voce non disponibile',
    status: {
      requesting: 'Richiesta…',
      connecting: 'Connessione…',
      listening: 'In ascolto…',
      thinking: 'Sto pensando…',
      speaking: 'Sto parlando…',
    },
    hintIdle:
      'Il browser chiederà l’accesso al microfono. Puoi fermarti o continuare per iscritto.',
    hintError: 'La voce si è fermata in sicurezza. La chat scritta è ancora disponibile.',
    hintActive: 'Puoi interrompere in modo naturale o tornare al testo.',
    settingsHint:
      'Usa il microfono per una conversazione parlata. La chat scritta resta disponibile.',
    guide: 'Guida',
    lineInterrupted: '(interrotto)',
    captionFinalizing: '(interrotto; in completamento)',
    captionInProgress: '(sottotitolo in corso)',
    bannerFinalizing: 'Interrotto; in completamento',
    bannerInProgress: 'Sottotitolo in corso',
    liveCaption: 'Sottotitolo vocale in diretta',
    captionText: 'Testo del sottotitolo',
    captionUpdates: 'Aggiornamenti del sottotitolo vocale',
    announceStarted: 'Sottotitolo vocale avviato.',
    announceInterrupted: 'Risposta vocale interrotta. Completamento del sottotitolo.',
    errors: {
      denied:
        'L’accesso al microfono è stato negato. Puoi continuare per iscritto o cambiare l’autorizzazione del browser e riprovare.',
      unsupported: 'Questo browser non supporta la voce. Puoi continuare per iscritto.',
      timeout:
        'La richiesta del microfono ha richiesto troppo tempo. Continua per iscritto, controlla l’autorizzazione del browser o riprova la voce.',
      connect: 'Impossibile collegare la voce. Puoi continuare per iscritto o riprovare.',
      busy: 'La voce è occupata o ha raggiunto il limite di questo luogo. Continua per iscritto e riprova più tardi.',
      provider: 'La connessione vocale ha segnalato un errore. Continua per iscritto o riprova.',
      network:
        'La connessione di rete della voce si è interrotta. Continua per iscritto o riprova la voce.',
      microphone:
        'Il microfono si è fermato. Continua per iscritto o ricollega la voce dopo aver controllato il dispositivo.',
    },
  },
  Português: {
    start: 'Iniciar conversa por voz',
    end: 'Encerrar conversa por voz',
    retry: 'Tentar conversa por voz novamente',
    talk: 'Falar',
    endShort: 'Encerrar voz',
    retryShort: 'Tentar voz novamente',
    title: 'Conversa por voz',
    unavailable: 'Voz indisponível',
    status: {
      requesting: 'Solicitando…',
      connecting: 'Conectando…',
      listening: 'Ouvindo…',
      thinking: 'Pensando…',
      speaking: 'Falando…',
    },
    hintIdle: 'Seu navegador pedirá acesso ao microfone. Você pode parar ou continuar por texto.',
    hintError: 'A voz foi interrompida com segurança. O chat por texto continua disponível.',
    hintActive: 'Você pode interromper naturalmente ou voltar ao texto.',
    settingsHint: 'Use o microfone para uma conversa falada. O chat por texto continua disponível.',
    guide: 'Guia',
    lineInterrupted: '(interrompido)',
    captionFinalizing: '(interrompido; finalizando)',
    captionInProgress: '(legenda em andamento)',
    bannerFinalizing: 'Interrompido; finalizando',
    bannerInProgress: 'Legenda em andamento',
    liveCaption: 'Legenda de voz ao vivo',
    captionText: 'Texto da legenda',
    captionUpdates: 'Atualizações da legenda de voz',
    announceStarted: 'Legenda de voz iniciada.',
    announceInterrupted: 'Resposta de voz interrompida. Finalizando a legenda.',
    errors: {
      denied:
        'O acesso ao microfone foi negado. Você pode continuar por texto ou alterar a permissão do navegador e tentar novamente.',
      unsupported: 'Este navegador não é compatível com voz. Você pode continuar por texto.',
      timeout:
        'A solicitação do microfone demorou demais. Continue por texto, verifique a permissão do navegador ou tente a voz novamente.',
      connect:
        'Não foi possível conectar a voz. Você pode continuar por texto ou tentar novamente.',
      busy: 'A voz está ocupada ou atingiu o limite deste local. Continue por texto e tente mais tarde.',
      provider: 'A conexão de voz informou um erro. Continue por texto ou tente novamente.',
      network: 'A conexão de rede da voz foi perdida. Continue por texto ou tente a voz novamente.',
      microphone:
        'O microfone parou. Continue por texto ou reconecte a voz depois de verificar o dispositivo.',
    },
  },
  中文: {
    start: '开始语音对话',
    end: '结束语音对话',
    retry: '重试语音对话',
    talk: '说话',
    endShort: '结束语音',
    retryShort: '重试语音',
    title: '语音对话',
    unavailable: '语音不可用',
    status: {
      requesting: '正在请求…',
      connecting: '正在连接…',
      listening: '正在聆听…',
      thinking: '正在思考…',
      speaking: '正在说话…',
    },
    hintIdle: '浏览器会先请求麦克风权限。你可以随时停止或继续文字聊天。',
    hintError: '语音已安全停止。文字聊天仍然可用。',
    hintActive: '你可以随时打断，或切换回文字。',
    settingsHint: '使用麦克风进行语音对话。文字聊天仍然可用。',
    guide: '导览',
    lineInterrupted: '（已中断）',
    captionFinalizing: '（已中断；正在完成）',
    captionInProgress: '（字幕生成中）',
    bannerFinalizing: '已中断；正在完成',
    bannerInProgress: '字幕生成中',
    liveCaption: '实时语音字幕',
    captionText: '字幕文本',
    captionUpdates: '语音字幕更新',
    announceStarted: '语音字幕已开始。',
    announceInterrupted: '语音回答已中断。正在完成字幕。',
    errors: {
      denied: '麦克风权限被拒绝。你可以继续文字聊天，或更改浏览器权限后重试。',
      unsupported: '此浏览器不支持语音。你可以继续文字聊天。',
      timeout: '麦克风请求超时。请继续文字聊天、检查浏览器权限，或再次尝试语音。',
      connect: '语音无法连接。你可以继续文字聊天或重试。',
      busy: '语音繁忙或已达到此场所的限额。请继续文字聊天，稍后再试。',
      provider: '语音连接报告了错误。请继续文字聊天或重试。',
      network: '语音网络连接已断开。请继续文字聊天或再次尝试语音。',
      microphone: '麦克风已停止。请继续文字聊天，或检查设备后重新连接语音。',
    },
  },
  日本語: {
    start: '音声会話を開始',
    end: '音声会話を終了',
    retry: '音声会話をもう一度試す',
    talk: '話す',
    endShort: '音声を終了',
    retryShort: '音声を再試行',
    title: '音声会話',
    unavailable: '音声は利用できません',
    status: {
      requesting: 'リクエスト中…',
      connecting: '接続中…',
      listening: '聞いています…',
      thinking: '考えています…',
      speaking: '話しています…',
    },
    hintIdle:
      'マイクを使う前にブラウザが許可を求めます。いつでも停止したり、テキストで続けたりできます。',
    hintError: '音声は安全に停止しました。テキストチャットは引き続き利用できます。',
    hintActive: '自然に話をさえぎったり、テキストに戻ったりできます。',
    settingsHint: 'マイクを使って音声で会話します。テキストチャットも引き続き利用できます。',
    guide: 'ガイド',
    lineInterrupted: '（中断）',
    captionFinalizing: '（中断・確定中）',
    captionInProgress: '（字幕を作成中）',
    bannerFinalizing: '中断・確定中',
    bannerInProgress: '字幕を作成中',
    liveCaption: 'ライブ音声字幕',
    captionText: '字幕テキスト',
    captionUpdates: '音声字幕の更新',
    announceStarted: '音声字幕を開始しました。',
    announceInterrupted: '音声の回答が中断されました。字幕を確定しています。',
    errors: {
      denied:
        'マイクへのアクセスが拒否されました。テキストで続けるか、ブラウザの許可を変更してもう一度お試しください。',
      unsupported: 'このブラウザは音声に対応していません。テキストで続けられます。',
      timeout:
        'マイクのリクエストに時間がかかりすぎました。テキストで続けるか、ブラウザの許可を確認するか、もう一度音声をお試しください。',
      connect: '音声に接続できませんでした。テキストで続けるか、もう一度お試しください。',
      busy: '音声が混み合っているか、この施設の上限に達しました。テキストで続けて、後でもう一度お試しください。',
      provider: '音声接続でエラーが報告されました。テキストで続けるか、もう一度お試しください。',
      network:
        '音声のネットワーク接続が切れました。テキストで続けるか、もう一度音声をお試しください。',
      microphone:
        'マイクが停止しました。テキストで続けるか、デバイスを確認してから音声に再接続してください。',
    },
  },
  한국어: {
    start: '음성 대화 시작',
    end: '음성 대화 종료',
    retry: '음성 대화 다시 시도',
    talk: '말하기',
    endShort: '음성 종료',
    retryShort: '음성 다시 시도',
    title: '음성 대화',
    unavailable: '음성을 사용할 수 없음',
    status: {
      requesting: '요청 중…',
      connecting: '연결 중…',
      listening: '듣는 중…',
      thinking: '생각하는 중…',
      speaking: '말하는 중…',
    },
    hintIdle:
      '마이크를 사용하기 전에 브라우저가 권한을 요청합니다. 언제든 멈추거나 텍스트로 계속할 수 있습니다.',
    hintError: '음성이 안전하게 중지되었습니다. 텍스트 채팅은 계속 사용할 수 있습니다.',
    hintActive: '자연스럽게 말을 끊거나 텍스트로 돌아갈 수 있습니다.',
    settingsHint: '마이크로 음성 대화를 나눕니다. 텍스트 채팅도 계속 사용할 수 있습니다.',
    guide: '가이드',
    lineInterrupted: '(중단됨)',
    captionFinalizing: '(중단됨, 마무리 중)',
    captionInProgress: '(자막 생성 중)',
    bannerFinalizing: '중단됨, 마무리 중',
    bannerInProgress: '자막 생성 중',
    liveCaption: '실시간 음성 자막',
    captionText: '자막 텍스트',
    captionUpdates: '음성 자막 업데이트',
    announceStarted: '음성 자막이 시작되었습니다.',
    announceInterrupted: '음성 답변이 중단되었습니다. 자막을 마무리하는 중입니다.',
    errors: {
      denied:
        '마이크 접근이 거부되었습니다. 텍스트로 계속하거나 브라우저 권한을 변경한 후 다시 시도하세요.',
      unsupported: '이 브라우저는 음성을 지원하지 않습니다. 텍스트로 계속할 수 있습니다.',
      timeout:
        '마이크 요청이 너무 오래 걸렸습니다. 텍스트로 계속하거나, 브라우저 권한을 확인하거나, 음성을 다시 시도하세요.',
      connect: '음성에 연결하지 못했습니다. 텍스트로 계속하거나 다시 시도하세요.',
      busy: '음성이 혼잡하거나 이 장소의 한도에 도달했습니다. 텍스트로 계속하고 나중에 다시 시도하세요.',
      provider: '음성 연결에서 오류가 보고되었습니다. 텍스트로 계속하거나 다시 시도하세요.',
      network: '음성 네트워크 연결이 끊어졌습니다. 텍스트로 계속하거나 음성을 다시 시도하세요.',
      microphone:
        '마이크가 중지되었습니다. 텍스트로 계속하거나 기기를 확인한 후 음성을 다시 연결하세요.',
    },
  },
  العربية: {
    start: 'بدء محادثة صوتية',
    end: 'إنهاء المحادثة الصوتية',
    retry: 'إعادة محاولة المحادثة الصوتية',
    talk: 'تحدّث',
    endShort: 'إنهاء الصوت',
    retryShort: 'أعد محاولة الصوت',
    title: 'محادثة صوتية',
    unavailable: 'الصوت غير متاح',
    status: {
      requesting: 'جارٍ الطلب…',
      connecting: 'جارٍ الاتصال…',
      listening: 'يستمع…',
      thinking: 'يفكر…',
      speaking: 'يتحدث…',
    },
    hintIdle: 'سيطلب متصفحك الإذن قبل استخدام الميكروفون. يمكنك التوقف أو المتابعة كتابةً.',
    hintError: 'توقف الصوت بأمان. لا تزال الدردشة النصية متاحة.',
    hintActive: 'يمكنك المقاطعة بشكل طبيعي أو العودة إلى الكتابة.',
    settingsHint: 'استخدم الميكروفون لمحادثة منطوقة. تبقى الدردشة النصية متاحة.',
    guide: 'المرشد',
    lineInterrupted: '(مقاطَع)',
    captionFinalizing: '(مقاطَع؛ جارٍ الإكمال)',
    captionInProgress: '(الترجمة النصية قيد الإعداد)',
    bannerFinalizing: 'مقاطَع؛ جارٍ الإكمال',
    bannerInProgress: 'الترجمة النصية قيد الإعداد',
    liveCaption: 'ترجمة نصية مباشرة للصوت',
    captionText: 'نص الترجمة',
    captionUpdates: 'تحديثات الترجمة النصية للصوت',
    announceStarted: 'بدأت الترجمة النصية للصوت.',
    announceInterrupted: 'تمت مقاطعة الرد الصوتي. جارٍ إكمال الترجمة النصية.',
    errors: {
      denied:
        'تم رفض الوصول إلى الميكروفون. يمكنك المتابعة كتابةً أو تغيير إذن المتصفح والمحاولة مرة أخرى.',
      unsupported: 'هذا المتصفح لا يدعم الصوت. يمكنك المتابعة كتابةً.',
      timeout:
        'استغرق طلب الميكروفون وقتًا طويلاً. تابع كتابةً أو تحقّق من إذن المتصفح أو جرّب الصوت مرة أخرى.',
      connect: 'تعذّر الاتصال بالصوت. يمكنك المتابعة كتابةً أو المحاولة مرة أخرى.',
      busy: 'الصوت مشغول أو بلغ الحد المسموح لهذا المكان. تابع كتابةً وحاول لاحقًا.',
      provider: 'أبلغ اتصال الصوت عن خطأ. تابع كتابةً أو حاول مرة أخرى.',
      network: 'انقطع اتصال الشبكة الخاص بالصوت. تابع كتابةً أو جرّب الصوت مرة أخرى.',
      microphone: 'توقف الميكروفون. تابع كتابةً أو أعد توصيل الصوت بعد التحقق من الجهاز.',
    },
  },
}

export function getVisitorVoiceCopy(language: SupportedChatLanguage = 'English'): VisitorVoiceCopy {
  return VOICE_COPY[language]
}
