let currentRoomId = null;
let isHost = false;
let roomUnsubscribe = null;
let roomsListInterval = null; // onSnapshot 대신 주기적 갱신용 타이머

// WebRTC Variables
let peerConnection = null;
let dataChannel = null;
let isWebRTCConnected = false;
let gameSessionStarted = false; // 게임 세션 중복 시작 방지
let callerCandidatesUnsubscribe = null;
let calleeCandidatesUnsubscribe = null;

const rtcConfig = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ]
};

// ============================================
// 로비 및 방 관리
// ============================================

window.openMultiplayerLobby = function(btn) {
    if (!window.currentUserData) {
        alert("멀티플레이를 하려면 로그인이 필요합니다.");
        openAccountMenu();
        return;
    }
    
    if(btn) {
        btn.style.transform = 'scale(0.9)';
        setTimeout(() => btn.style.transform = '', 100);
    }
    document.getElementById('main-menu').classList.add('hidden');
    document.getElementById('multi-lobby-overlay').classList.remove('hidden');
    
    refreshRoomList();
    // 10초마다 자동 갱신 (onSnapshot 대신 → 읽기 횟수 90% 절감)
    if (roomsListInterval) clearInterval(roomsListInterval);
    roomsListInterval = setInterval(refreshRoomList, 10000);
};

window.closeMultiplayerLobby = function() {
    if (roomsListInterval) clearInterval(roomsListInterval);
    document.getElementById('multi-lobby-overlay').classList.add('hidden');
    document.getElementById('main-menu').classList.remove('hidden');
};

window.refreshRoomList = async function() {
    const container = document.getElementById('room-list-container');
    container.innerHTML = '<div style="color:#bdc3c7; text-align:center; padding:20px;">불러오는 중...</div>';
    
    try {
        // Supabase DB 쿼리
        const { data: snapshot, error } = await window.supabaseClient
            .from('rooms')
            .select('*')
            .in('status', ['waiting', 'playing']);
            
        if (error) throw error;
        
        container.innerHTML = '';
        let count = 0;
        
        snapshot.forEach((data) => {
            if (data.status === 'waiting' || data.status === 'playing') {
                count++;
                const isFull = data.players && data.players.length >= 2;
                const lockIcon = data.password ? '🔒' : '🔓';
                const statusText = data.status === 'playing' ? '<span style="color:#e74c3c">게임 중</span>' : 
                                   (isFull ? '<span style="color:#e74c3c">가득 참</span>' : '<span style="color:#2ecc71">대기 중</span>');
                
                const btnHtml = `
                    <div style="background:rgba(255,255,255,0.05); border:1px solid #7f8c8d; border-radius:5px; padding:15px; display:flex; justify-content:space-between; align-items:center;">
                        <div>
                            <div style="font-size:20px; font-weight:bold; color:white; margin-bottom:5px;">
                                ${lockIcon} ${data.name}
                            </div>
                            <div style="font-size:14px; color:#bdc3c7;">
                                방장: ${data.hostName} | 인원: ${data.players ? data.players.length : 0}/2 | 상태: ${statusText}
                            </div>
                        </div>
                        <button class="menu-btn" onclick="openJoinRoomModal('${data.id}', ${data.password ? 'true' : 'false'})" 
                            style="font-size:16px; padding:8px 20px; width:auto; min-width:auto; border-color:${isFull || data.status==='playing' ? '#7f8c8d' : '#3498db'}; ${isFull || data.status==='playing' ? 'pointer-events:none; opacity:0.5;' : ''}">
                            입장하기
                        </button>
                    </div>
                `;
                container.innerHTML += btnHtml;
            }
        });
        
        if (count === 0) {
            container.innerHTML = '<div style="color:#bdc3c7; text-align:center; padding:20px;">현재 생성된 방이 없습니다.</div>';
        }
    } catch(error) {
        console.error("방 목록 로드 실패:", error);
        container.innerHTML = '<div style="color:#e74c3c; text-align:center; padding:20px;">방 목록을 불러오지 못했습니다.</div>';
    }
};

window.openCreateRoomModal = function() {
    document.getElementById('create-room-name').value = `${window.currentUserData.nickname}의 방`;
    document.getElementById('create-room-pw').value = '';
    document.getElementById('create-room-overlay').classList.remove('hidden');
};

window.handleCreateRoom = async function() {
    const name = document.getElementById('create-room-name').value.trim();
    const pw = document.getElementById('create-room-pw').value;
    
    if (!name || !pw) {
        alert("방 제목과 비밀번호를 모두 입력해주세요.");
        return;
    }
    
    try {
        const { data: newRoom, error } = await window.supabaseClient
            .from('rooms')
            .insert([{
                name: name,
                password: pw,
                host_id: window.currentUserData.id,
                host_name: window.currentUserData.nickname,
                players: [window.currentUserData.id],
                status: 'waiting',
                p1Ready: false,
                p2Ready: false,
                p1Char: null,
                p2Char: null,
                p1Name: window.currentUserData.nickname,
                p2Name: null
            }])
            .select()
            .single();
            
        if (error) throw error;
        
        document.getElementById('create-room-overlay').classList.add('hidden');
        joinRoomInternal(newRoom.id, true);
    } catch(e) {
        console.error(e);
        alert("방 생성 실패: " + e.message);
    }
};

window.openJoinRoomModal = function(roomId, hasPassword) {
    if (!hasPassword) {
        joinRoomInternal(roomId, false, "");
        return;
    }
    document.getElementById('join-room-id').value = roomId;
    document.getElementById('join-room-pw').value = '';
    document.getElementById('room-pw-overlay').classList.remove('hidden');
};

window.handleJoinRoom = async function() {
    const roomId = document.getElementById('join-room-id').value;
    const pw = document.getElementById('join-room-pw').value;
    if (!pw) { alert("비밀번호를 입력해주세요."); return; }
    document.getElementById('room-pw-overlay').classList.add('hidden');
    joinRoomInternal(roomId, false, pw);
};

async function joinRoomInternal(roomId, isCreatingHost, password = "") {
    try {
        if (!isCreatingHost) {
            const { data, error } = await window.supabaseClient
                .from('rooms')
                .select('*')
                .eq('id', roomId)
                .single();
                
            if (error || !data) {
                alert("방이 존재하지 않습니다.");
                return;
            }
            if (data.password && data.password !== password) {
                alert("비밀번호가 틀렸습니다.");
                return;
            }
            if (data.players && data.players.length >= 2) {
                alert("방이 가득 찼습니다.");
                return;
            }
            
            const newPlayers = [...data.players, window.currentUserData.id];
            const { error: updateError } = await window.supabaseClient
                .from('rooms')
                .update({
                    players: newPlayers,
                    p2Name: window.currentUserData.nickname
                })
                .eq('id', roomId);
                
            if (updateError) throw updateError;
        }
        
        currentRoomId = roomId;
        isHost = isCreatingHost;
        
        goToMultiplayerCharSelect();
    } catch(e) {
        alert("방 접속 에러: " + e.message);
    }
}

function goToMultiplayerCharSelect() {
    document.getElementById('multi-lobby-overlay').classList.add('hidden');
    currentMode = 'multiplayer';
    const label = document.getElementById('char-select-mode-label');
    label.textContent = '멀티 플레이 - ' + (isHost ? '방장' : '참가자');
    label.style.color = '#3498db';
    
    const cpuBlock = document.getElementById('cpu-select-block');
    if (cpuBlock) cpuBlock.style.display = 'none';
    
    document.getElementById('char-select-screen').classList.remove('hidden');
}

window.confirmCharacterSelection = async function(btn) {
    if (!selectedCharId) {
        alert("캐릭터를 선택해주세요!");
        return;
    }
    
    if(btn) {
        btn.style.transform = 'scale(0.9)';
        setTimeout(() => btn.style.transform = '', 100);
    }
    
    try {
        if (isHost) {
            await window.supabaseClient.from('rooms').update({ p1Char: selectedCharId, p1Ready: true }).eq('id', currentRoomId);
            window.p1CharId = selectedCharId;
        } else {
            await window.supabaseClient.from('rooms').update({ p2Char: selectedCharId, p2Ready: true }).eq('id', currentRoomId);
            window.p2CharId = selectedCharId;
        }
        
        document.getElementById('char-select-screen').classList.add('hidden');
        document.getElementById('multi-waiting-room').classList.remove('hidden');
        
        startWaitingRoomListener();
        
    } catch(e) {
        console.error(e);
        alert("캐릭터 확정 실패: " + e.message);
    }
};

function startWaitingRoomListener() {
    if (roomUnsubscribe) roomUnsubscribe();
    
    // 최초 1회 로드
    window.supabaseClient.from('rooms').select('*').eq('id', currentRoomId).single().then(({data}) => {
        if (data) updateWaitingRoomUI(data);
    });

    // Supabase Realtime 구독
    const roomChannel = window.supabaseClient.channel('custom-room-channel')
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rooms', filter: 'id=eq.' + currentRoomId }, payload => {
            updateWaitingRoomUI(payload.new);
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'rooms', filter: 'id=eq.' + currentRoomId }, () => {
            alert("방장이 방을 폭파했습니다.");
            leaveMultiplayerRoom();
        })
        .subscribe();
        
    roomUnsubscribe = () => { window.supabaseClient.removeChannel(roomChannel); };
}

async function updateWaitingRoomUI(data) {
        
        // P1/P2 CharId 기록 (게임 시작 시 사용)
        if (data.p1Char) window.p1CharId = data.p1Char;
        if (data.p2Char) window.p2CharId = data.p2Char;
        
        const myCharId = isHost ? data.p1Char : data.p2Char;
        const myName = isHost ? data.p1Name : data.p2Name;
        
        if (myCharId && CHAR_COMPENDIUM[myCharId]) {
            document.getElementById('waiting-my-char').innerHTML = `<div style="width:100px; height:100px;">${CHAR_COMPENDIUM[myCharId].svgIcon}</div>`;
        }
        document.getElementById('waiting-my-name').textContent = myName || '알 수 없음';
        
        const oppName = isHost ? data.p2Name : data.p1Name;
        const oppReady = isHost ? data.p2Ready : data.p1Ready;
        
        const oppCharEl = document.getElementById('waiting-opp-char');
        const oppNameEl = document.getElementById('waiting-opp-name');
        const oppStatusEl = document.getElementById('waiting-opp-status');
        
        if (oppName) {
            oppNameEl.textContent = '??? (비공개)';
            if (oppReady) {
                oppCharEl.innerHTML = `<span style="font-size:80px;">✅</span>`;
                oppStatusEl.textContent = "준비 완료!";
                oppStatusEl.style.color = "#2ecc71";
            } else {
                oppCharEl.innerHTML = `<span style="font-size:80px;">⏳</span>`;
                oppStatusEl.textContent = "캐릭터 고르는 중...";
                oppStatusEl.style.color = "#f39c12";
            }
        } else {
            oppCharEl.innerHTML = '?';
            oppNameEl.textContent = '비공개';
            oppStatusEl.textContent = "접속 대기 중...";
            oppStatusEl.style.color = "#95a5a6";
        }
        
        if (isHost && data.p1Ready && data.p2Ready && data.status !== 'playing') {
            document.getElementById('btn-start-multi').style.display = 'block';
            document.getElementById('waiting-room-message').textContent = '상대방이 준비를 마쳤습니다! 게임을 시작하세요.';
        } else if (!isHost && data.p1Ready && data.p2Ready && data.status !== 'playing') {
            document.getElementById('waiting-room-message').textContent = '방장이 게임을 시작하기를 기다리는 중...';
        }
        
        // WebRTC 시그널링 시작
        if (data.status === 'playing' && !peerConnection) {
            document.getElementById('btn-start-multi').style.display = 'none';
            document.getElementById('waiting-room-message').textContent = 'P2P 연결 설정 중... (WebRTC)';
            initWebRTC();
        }
}

window.startMultiplayerGame = async function() {
    if (!isHost || !currentRoomId) return;
    try {
        await window.supabaseClient.from('rooms').update({ status: 'playing' }).eq('id', currentRoomId);
    } catch(e) {
        console.error(e);
        alert("게임 시작 실패: " + e.message);
    }
};

window.leaveMultiplayerRoom = async function() {
    if (roomUnsubscribe) { roomUnsubscribe(); roomUnsubscribe = null; }
    if (signalChannel) { window.supabaseClient.removeChannel(signalChannel); signalChannel = null; }
    
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    if (dataChannel) {
        dataChannel.close();
        dataChannel = null;
    }
    isWebRTCConnected = false;
    
    if (currentRoomId) {
        try {
            if (isHost) {
                await window.supabaseClient.from('rooms').delete().eq('id', currentRoomId);
            } else {
                const { data } = await window.supabaseClient.from('rooms').select('*').eq('id', currentRoomId).single();
                if (data && data.players) {
                    const newPlayers = data.players.filter(uid => uid !== window.currentUserData.id);
                    await window.supabaseClient.from('rooms').update({
                        players: newPlayers, p2Name: null, p2Char: null, p2Ready: false
                    }).eq('id', currentRoomId);
                }
            }
        } catch(e) { console.error("방 나가기 오류:", e); }
    }
    
    currentRoomId = null;
    isHost = false;
    gameSessionStarted = false; // 플래그 초기화
    currentMode = 'vscpu'; // 솔로 플레이로 복귀
    window.p1CharId = null;
    window.p2CharId = null;
    
    document.getElementById('btn-start-multi').style.display = 'none';
    document.getElementById('multi-waiting-room').classList.add('hidden');
    document.getElementById('char-select-screen').classList.add('hidden');
    document.getElementById('multi-lobby-overlay').classList.remove('hidden');
    
    refreshRoomList();
};

// ============================================
// WebRTC 통신 로직
// ============================================

let signalChannel = null;
let offerCreated = false;

async function initWebRTC() {
    peerConnection = new RTCPeerConnection(rtcConfig);
    
    // DB 쓰기 없는 초고속 실시간 브로드캐스트 채널 생성
    signalChannel = window.supabaseClient.channel('webrtc-' + currentRoomId);
    
    // 상대방 신호(Offer, Answer, ICE, Ready) 수신 대기
    signalChannel.on('broadcast', { event: 'signal' }, async ({ payload: data }) => {
        if (data.sender === window.currentUserData.id) return; // 자기가 보낸 건 무시
        
        try {
            if (data.type === 'guest_ready' && isHost && !offerCreated) {
                offerCreated = true;
                // 참가자(Guest)가 채널에 접속 완료하면 방장이 Offer 전송 시작
                const offer = await peerConnection.createOffer();
                await peerConnection.setLocalDescription(offer);
                signalChannel.send({ type: 'broadcast', event: 'signal', payload: { sender: window.currentUserData.id, type: 'offer', offer } });
            } else if (data.type === 'offer' && !isHost) {
                await peerConnection.setRemoteDescription(new RTCSessionDescription(data.offer));
                const answer = await peerConnection.createAnswer();
                await peerConnection.setLocalDescription(answer);
                signalChannel.send({ type: 'broadcast', event: 'signal', payload: { sender: window.currentUserData.id, type: 'answer', answer } });
            } else if (data.type === 'answer' && isHost) {
                await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
            } else if (data.type === 'candidate') {
                await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
            }
        } catch(e) { console.error("시그널링 처리 에러:", e); }
    });

    peerConnection.addEventListener('icecandidate', event => {
        if (!event.candidate) return;
        signalChannel.send({ type: 'broadcast', event: 'signal', payload: { sender: window.currentUserData.id, type: 'candidate', candidate: event.candidate.toJSON() } });
    });
    
    peerConnection.addEventListener('connectionstatechange', () => {
        console.log("WebRTC State:", peerConnection.connectionState);
        if (peerConnection.connectionState === 'connected') {
            document.getElementById('waiting-room-message').textContent = '연결 완료! 게임을 시작합니다...';
            if (!gameSessionStarted) {
                gameSessionStarted = true;
                setTimeout(() => {
                    if (window.startMultiplayerGameSession) window.startMultiplayerGameSession();
                }, 300);
            }
        } else if (peerConnection.connectionState === 'disconnected' || peerConnection.connectionState === 'failed') {
            alert("연결이 끊어졌습니다.");
            leaveMultiplayerRoom();
        }
    });
    
    if (isHost) {
        dataChannel = peerConnection.createDataChannel('gameData', { ordered: false, maxRetransmits: 0 });
        setupDataChannel(dataChannel);
    } else {
        peerConnection.addEventListener('datachannel', event => {
            dataChannel = event.channel;
            setupDataChannel(dataChannel);
        });
    }

    // 채널 구독 성공 시, 참가자(Guest)가 준비 완료 신호를 방장에게 전송
    signalChannel.subscribe(async (status) => {
        if (status === 'SUBSCRIBED' && !isHost) {
            // 방장이 구독하기 전에 신호가 날아갈 수 있으므로 확실히 연결될 때까지 1초마다 재전송
            const readyInterval = setInterval(() => {
                if (peerConnection.signalingState !== 'stable' || peerConnection.connectionState === 'connected') {
                    clearInterval(readyInterval);
                    return;
                }
                signalChannel.send({ type: 'broadcast', event: 'signal', payload: { sender: window.currentUserData.id, type: 'guest_ready' } });
            }, 1000);
            signalChannel.send({ type: 'broadcast', event: 'signal', payload: { sender: window.currentUserData.id, type: 'guest_ready' } });
        }
    });
}

function setupDataChannel(channel) {
    channel.binaryType = 'arraybuffer';
    
    channel.onopen = () => {
        console.log("DataChannel Open!");
        isWebRTCConnected = true;
        // 게임 시작은 connectionstatechange에서 처리
        // (DataChannel onopen이 먼저 오는 경우 대비 백업)
        if (!gameSessionStarted) {
            gameSessionStarted = true;
            if (window.startMultiplayerGameSession) window.startMultiplayerGameSession();
        }
    };
    
    channel.onclose = () => {
        isWebRTCConnected = false;
        alert("상대방과의 통신이 끊어졌습니다.");
        leaveMultiplayerRoom();
    };
    
    channel.onmessage = (event) => {
        // 여기서 Host <-> Guest 데이터 수신 처리 (다음 단계 구현)
        handleNetworkMessage(event.data);
    };
}



// 네트워크 메시지 발송 헬퍼 (Host -> Guest, Guest -> Host)
window.sendNetworkMessage = function(data) {
    if (isWebRTCConnected && dataChannel && dataChannel.readyState === 'open') {
        dataChannel.send(JSON.stringify(data));
    }
};

function handleNetworkMessage(rawData) {
    try {
        const msg = JSON.parse(rawData);
        if (isHost && msg.type === 'input') {
            // 방장은 참가자(P2)의 키보드 입력을 받아온다
            window.p2NetworkKeys = msg.keys;
            window.p2NetworkJustPressed = msg.justPressed;
        } else if (!isHost && msg.type === 'sync') {
            // 참가자는 방장으로부터 물리 좌표, 체력 등을 받아 화면만 업데이트한다
            // window.getMultiPlayers()로 main.js의 p1, p2를 가져온다
            const players = window.getMultiPlayers ? window.getMultiPlayers() : null;
            if (players && msg.state) {
                if (players.p1 && msg.state.p1) Object.assign(players.p1, msg.state.p1);
                if (players.p2 && msg.state.p2) Object.assign(players.p2, msg.state.p2);
            }
        }
    } catch(e) {}
}



