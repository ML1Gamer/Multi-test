// Multiplayer client handler using Supabase Realtime
// Fixed version with proper broadcast configuration

const SUPABASE_URL = 'https://gdyhdywnlnaqwqtmwadx.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_VQbRK1tUFZIf37baWdeAKw_E5LZm6Sg';

const multiplayer = {
    enabled: false,
    supabase: null,
    channel: null,
    roomCode: null,
    playerId: null,
    playerName: null,
    isHost: false,
    players: new Map(),
    lastUpdateSent: 0,
    updateInterval: 50,
    roomId: null,
    difficulty: null
};

// Initialize Supabase client
async function initSupabase() {
    if (multiplayer.supabase) return multiplayer.supabase;
    
    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
    multiplayer.supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    console.log('✅ Supabase initialized');
    return multiplayer.supabase;
}

// Generate unique player ID
function generatePlayerId() {
    return 'player_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
}

// Generate room code
function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let result = '';
    for (let i = 0; i < 6; i++) {
        result += chars[Math.floor(Math.random() * chars.length)];
    }
    return result;
}

// Create multiplayer room
async function createMultiplayerRoom(difficulty) {
    console.log('🎮 Creating room with difficulty:', difficulty);
    multiplayer.enabled = true;
    multiplayer.playerId = generatePlayerId();
    multiplayer.playerName = prompt('Enter your name:', 'Player') || 'Player';
    multiplayer.isHost = true;
    multiplayer.roomCode = generateRoomCode();
    multiplayer.difficulty = difficulty;

    try {
        const supabase = await initSupabase();
        
        // Create room in database
        console.log('📝 Inserting room into database...');
        const { data: room, error: roomError } = await supabase
            .from('game_rooms')
            .insert({
                room_code: multiplayer.roomCode,
                difficulty: difficulty,
                host_id: multiplayer.playerId,
                status: 'waiting'
            })
            .select()
            .single();

        if (roomError) {
            console.error('❌ Room creation error:', roomError);
            throw roomError;
        }
        
        console.log('✅ Room created:', room);
        multiplayer.roomId = room.id;

        // Add host as player
        console.log('👤 Adding host as player...');
        const { error: playerError } = await supabase.from('room_players').insert({
            room_id: room.id,
            player_id: multiplayer.playerId,
            player_name: multiplayer.playerName,
            is_host: true
        });

        if (playerError) {
            console.error('❌ Player insert error:', playerError);
            throw playerError;
        }

        // Subscribe to room channel
        console.log('📡 Subscribing to room channel...');
        await subscribeToRoom(room.id);
        showMultiplayerLobby();
        
    } catch (error) {
        console.error('❌ Failed to create room:', error);
        alert('Failed to create room: ' + error.message);
        multiplayer.enabled = false;
    }
}

// Join multiplayer room
async function joinMultiplayerRoom(roomCode) {
    console.log('🚪 Joining room:', roomCode);
    multiplayer.enabled = true;
    multiplayer.playerId = generatePlayerId();
    multiplayer.playerName = prompt('Enter your name:', 'Player') || 'Player';
    multiplayer.isHost = false;
    multiplayer.roomCode = roomCode.toUpperCase();

    try {
        const supabase = await initSupabase();
        
        // Find room
        console.log('🔍 Looking for room...');
        const { data: room, error: roomError } = await supabase
            .from('game_rooms')
            .select('*')
            .eq('room_code', multiplayer.roomCode)
            .single();

        if (roomError || !room) {
            console.error('❌ Room not found:', roomError);
            alert('Room not found!');
            multiplayer.enabled = false;
            return;
        }

        console.log('✅ Found room:', room);
        multiplayer.roomId = room.id;
        multiplayer.difficulty = room.difficulty;

        // Add player to room
        console.log('👤 Adding player to room...');
        const { error: playerError } = await supabase.from('room_players').insert({
            room_id: room.id,
            player_id: multiplayer.playerId,
            player_name: multiplayer.playerName,
            is_host: false
        });

        if (playerError) {
            console.error('❌ Player insert error:', playerError);
            throw playerError;
        }

        // Subscribe to room channel
        console.log('📡 Subscribing to room channel...');
        await subscribeToRoom(room.id);
        
        // Notify others via broadcast
        console.log('📢 Broadcasting join...');
        multiplayer.channel.send({
            type: 'broadcast',
            event: 'player_joined',
            payload: { playerId: multiplayer.playerId, playerName: multiplayer.playerName }
        });

        showMultiplayerLobby();
        
    } catch (error) {
        console.error('❌ Failed to join room:', error);
        alert('Failed to join room: ' + error.message);
        multiplayer.enabled = false;
    }
}

// Subscribe to room channel for realtime updates
async function subscribeToRoom(roomId) {
    const supabase = await initSupabase();
    
    console.log('🔌 Creating channel for room:', roomId);
    
    // IMPORTANT: Enable self-receive for broadcasts so host can see their own game_started event
    multiplayer.channel = supabase.channel(`room:${roomId}`, {
        config: { 
            broadcast: { 
                self: true,  // host receives their own broadcasts
                ack: true    // request acknowledgment
            } 
        }
    });

    // Return a Promise that resolves only once the channel is truly SUBSCRIBED.
    // Previously .subscribe() was fire-and-forget so "await subscribeToRoom()"
    // returned before the channel was live, causing send() to fall back to REST.
    return new Promise((resolve, reject) => {
        multiplayer.channel
            .on('broadcast', { event: 'player_joined' }, ({ payload }) => {
                console.log('👋 Player joined:', payload);
                addChatMessage('System', `${payload.playerName} joined the game`);
                refreshPlayerList();
            })
            .on('broadcast', { event: 'player_left' }, ({ payload }) => {
                console.log('👋 Player left:', payload);
                addChatMessage('System', 'A player left the game');
                multiplayer.players.delete(payload.playerId);
                refreshPlayerList();
            })
            .on('broadcast', { event: 'game_started' }, ({ payload }) => {
                console.log('🎮 Game started broadcast received:', payload);
                startMultiplayerGame(payload.difficulty);
            })
            .on('broadcast', { event: 'player_update' }, ({ payload }) => {
                if (payload.playerId !== multiplayer.playerId) {
                    updateOtherPlayer(payload);
                }
            })
            .on('broadcast', { event: 'player_shot' }, ({ payload }) => {
                if (payload.playerId !== multiplayer.playerId) {
                    // Only show bullets if player is in same room
                    if (payload.gridX === game.gridX && payload.gridY === game.gridY) {
                        handleOtherPlayerShot(payload);
                    }
                }
            })
            .on('broadcast', { event: 'enemies_sync' }, ({ payload }) => {
                if (!multiplayer.isHost && payload.gridX === game.gridX && payload.gridY === game.gridY) {
                    syncEnemies(payload.enemies);
                }
            })
            .on('broadcast', { event: 'chat_message' }, ({ payload }) => {
                addChatMessage(payload.playerName, payload.message);
            })
            .on('broadcast', { event: 'room_changed' }, ({ payload }) => {
                if (payload.playerId !== multiplayer.playerId) {
                    handleOtherPlayerRoomChange(payload);
                }
                // Sync room state (visited/cleared) when someone enters
                if (payload.roomState && game.rooms[payload.gridY] && game.rooms[payload.gridY][payload.gridX]) {
                    const room = game.rooms[payload.gridY][payload.gridX];
                    room.visited = payload.roomState.visited;
                    room.cleared = payload.roomState.cleared;
                }
                // Sync all visited rooms for map sharing
                if (payload.visitedRooms) {
                    payload.visitedRooms.forEach(roomKey => {
                        game.visitedRooms.add(roomKey);
                        // Mark rooms as visited in the grid
                        const [x, y] = roomKey.split(',').map(Number);
                        if (game.rooms[y] && game.rooms[y][x]) {
                            game.rooms[y][x].visited = true;
                        }
                    });
                    updateMinimap(); // Update the minimap to show newly discovered rooms
                }
            })
            .on('broadcast', { event: 'spawn_indicators' }, ({ payload }) => {
                // Receive spawn indicators from host - only if in same room
                if (!multiplayer.isHost && payload.gridX === game.gridX && payload.gridY === game.gridY) {
                    game.enemySpawnIndicators = payload.indicators;
                }
            })
            .on('broadcast', { event: 'dungeon_seed' }, ({ payload }) => {
                // Receive dungeon seed from host and generate same dungeon
                if (!multiplayer.isHost) {
                    multiplayer.dungeonSeed = payload.seed;
                    generateDungeonWithSeed(payload.seed);
                }
            })
            .on('broadcast', { event: 'room_cleared' }, ({ payload }) => {
                // Sync room cleared status across all players
                if (game.rooms[payload.gridY] && game.rooms[payload.gridY][payload.gridX]) {
                    game.rooms[payload.gridY][payload.gridX].cleared = true;
                    // Unblock doors if player is in this room
                    if (game.gridX === payload.gridX && game.gridY === payload.gridY) {
                        game.doors.forEach(door => door.blocked = false);
                    }
                }
            })
            .subscribe((status) => {
                console.log('📡 Channel status:', status);
                if (status === 'SUBSCRIBED') {
                    console.log('✅ Successfully subscribed to channel');
                    resolve();
                } else if (status === 'CHANNEL_ERROR') {
                    console.error('❌ Channel subscription error');
                    reject(new Error('Channel subscription error'));
                } else if (status === 'TIMED_OUT') {
                    console.error('❌ Channel subscription timed out');
                    reject(new Error('Channel subscription timed out'));
                }
            });
    });
}

// Refresh player list from database
async function refreshPlayerList() {
    console.log('🔄 Refreshing player list...');
    const supabase = await initSupabase();
    const { data: players, error } = await supabase
        .from('room_players')
        .select('*')
        .eq('room_id', multiplayer.roomId);
    
    if (error) {
        console.error('❌ Error fetching players:', error);
        return;
    }
    
    console.log('👥 Current players:', players);
    if (players) {
        updatePlayerList(players.map(p => ({
            id: p.player_id,
            name: p.player_name,
            isHost: p.is_host
        })));
    }
}

// Show multiplayer lobby
function showMultiplayerLobby() {
    console.log('🏠 Showing lobby. isHost:', multiplayer.isHost);
    document.getElementById('mainMenu').style.display = 'none';
    document.getElementById('multiplayerLobby').style.display = 'flex';
    document.getElementById('lobbyRoomCode').textContent = multiplayer.roomCode;

    const startButton = document.getElementById('startGameButton');
    if (multiplayer.isHost) {
        console.log('✅ Showing start button for host');
        startButton.style.display = 'block';
    } else {
        console.log('❌ Hiding start button (not host)');
        startButton.style.display = 'none';
    }
    
    refreshPlayerList();
}

// Update player list in lobby
function updatePlayerList(players) {
    const list = document.getElementById('lobbyPlayerList');
    list.innerHTML = players.map(p =>
        `<div class="lobby-player ${p.id === multiplayer.playerId ? 'you' : ''}">
            ${p.name} ${p.isHost ? '(Host)' : ''} ${p.id === multiplayer.playerId ? '(You)' : ''}
        </div>`
    ).join('');
}

// Host starts the game
async function hostStartGame() {
    console.log('🎮 hostStartGame called');
    console.log('   isHost:', multiplayer.isHost);
    console.log('   roomId:', multiplayer.roomId);
    console.log('   difficulty:', multiplayer.difficulty);
    
    if (!multiplayer.isHost) {
        console.error('❌ Not host, cannot start game');
        alert('Only the host can start the game!');
        return;
    }
    
    if (!multiplayer.roomId) {
        console.error('❌ No room ID');
        alert('Error: No room ID found');
        return;
    }
    
    if (!multiplayer.channel) {
        console.error('❌ No channel');
        alert('Error: Not connected to room');
        return;
    }
    
    try {
        const supabase = await initSupabase();
        
        // Update room status
        console.log('📝 Updating room status to playing...');
        const { data: room, error: updateError } = await supabase
            .from('game_rooms')
            .update({ status: 'playing', started_at: new Date().toISOString() })
            .eq('id', multiplayer.roomId)
            .select()
            .single();

        if (updateError) {
            console.error('❌ Error updating room:', updateError);
            throw updateError;
        }
        
        console.log('✅ Room updated:', room);

        // Use stored difficulty
        const difficulty = multiplayer.difficulty;
        console.log('📡 Broadcasting game_started with difficulty:', difficulty);

        // Broadcast game start - this will trigger for ALL players including host
        const broadcastResult = await multiplayer.channel.send({
            type: 'broadcast',
            event: 'game_started',
            payload: { difficulty: difficulty }
        });
        
        console.log('📡 Broadcast sent:', broadcastResult);
        
        // Note: We DON'T call startMultiplayerGame() here
        // The broadcast event listener will call it for everyone including host
        
    } catch (error) {
        console.error('❌ Error in hostStartGame:', error);
        alert('Failed to start game: ' + error.message);
    }
}

// Start multiplayer game
function startMultiplayerGame(difficulty) {
    console.log('🎮 Starting multiplayer game with difficulty:', difficulty);
    
    document.getElementById('multiplayerLobby').style.display = 'none';
    document.getElementById('gameContainer').style.display = 'flex';
    document.getElementById('multiplayerUI').style.display = 'block';

    game.difficulty = difficulty;
    const modifier = DIFFICULTY_MODIFIERS[difficulty];
    document.getElementById('difficultyDisplay').textContent = modifier.displayName;

    game.player.health = modifier.oneHPMode ? 1 : 100;
    game.player.maxHealth = modifier.oneHPMode ? 1 : 100;
    game.player.level = 1;
    game.player.score = 0;
    game.player.money = 0;
    game.player.hasKey = false;
    game.player.weapons = [{ ...weaponTypes.melee }, { ...weaponTypes.pistol }];
    game.player.currentWeaponIndex = 1;
    game.player.speed = 5;
    game.player.gear = {
        helmet: null,
        vest: null,
        gloves: null,
        bag: null,
        shoes: null,
        ammoType: null
    };

    // Only host generates and broadcasts the dungeon seed
    if (multiplayer.isHost) {
        // Generate a seed for synchronized random generation
        const dungeonSeed = Math.floor(Math.random() * 1000000);
        multiplayer.dungeonSeed = dungeonSeed;
        
        // Broadcast the seed to all players
        multiplayer.channel.send({
            type: 'broadcast',
            event: 'dungeon_seed',
            payload: { seed: dungeonSeed }
        });
        
        // Generate dungeon with seed
        generateDungeonWithSeed(dungeonSeed);
    }
    // Non-host will receive seed via dungeon_seed event
    
    updateUI();
    game.paused = false;
    
    console.log('✅ Game started successfully');
}

// Send player update
function sendPlayerUpdate() {
    if (!multiplayer.enabled || !multiplayer.channel) return;

    const now = Date.now();
    if (now - multiplayer.lastUpdateSent < multiplayer.updateInterval) return;
    multiplayer.lastUpdateSent = now;

    multiplayer.channel.send({
        type: 'broadcast',
        event: 'player_update',
        payload: {
            playerId: multiplayer.playerId,
            x: game.player.x,
            y: game.player.y,
            angle: game.player.angle,
            health: game.player.health,
            currentWeapon: game.player.weapons[game.player.currentWeaponIndex]?.name,
            gridX: game.gridX,
            gridY: game.gridY
        }
    });

    // Also update database for persistence
    updatePlayerInDatabase();
}

// Update player in database
async function updatePlayerInDatabase() {
    if (!multiplayer.roomId) return;
    
    const supabase = await initSupabase();
    await supabase
        .from('room_players')
        .update({
            x: game.player.x,
            y: game.player.y,
            angle: game.player.angle,
            health: game.player.health,
            current_weapon: game.player.weapons[game.player.currentWeaponIndex]?.name,
            last_seen: new Date().toISOString()
        })
        .eq('room_id', multiplayer.roomId)
        .eq('player_id', multiplayer.playerId);
}

// Send shoot event
function sendShootEvent(bullet) {
    if (!multiplayer.enabled || !multiplayer.channel) return;

    multiplayer.channel.send({
        type: 'broadcast',
        event: 'player_shot',
        payload: {
            playerId: multiplayer.playerId,
            gridX: game.gridX,
            gridY: game.gridY,
            bullet: {
                x: bullet.x,
                y: bullet.y,
                vx: bullet.vx,
                vy: bullet.vy,
                damage: bullet.damage,
                color: bullet.color,
                size: bullet.size
            }
        }
    });
}

// Update other player's position
function updateOtherPlayer(data) {
    multiplayer.players.set(data.playerId, {
        x: data.x,
        y: data.y,
        angle: data.angle,
        health: data.health,
        currentWeapon: data.currentWeapon,
        gridX: data.gridX,
        gridY: data.gridY,
        lastUpdate: Date.now()
    });
}

// Handle other player shooting
function handleOtherPlayerShot(data) {
    const bullet = data.bullet;
    game.bullets.push({
        x: bullet.x,
        y: bullet.y,
        vx: bullet.vx,
        vy: bullet.vy,
        damage: bullet.damage,
        color: bullet.color || '#888',
        size: bullet.size || 4,
        isOtherPlayer: true
    });
}

// Sync enemies (for non-host players)
function syncEnemies(enemies) {
    if (multiplayer.isHost) return;
    
    // Update existing enemies or add new ones
    game.enemies = enemies.map(e => ({
        x: e.x,
        y: e.y,
        health: e.health,
        maxHealth: e.maxHealth || e.health,
        type: e.type,
        size: e.size,
        color: e.color,
        speed: e.speed || 1.0,
        wanderAngle: e.wanderAngle || Math.random() * Math.PI * 2,
        wanderTimer: e.wanderTimer || 0,
        lastShot: e.lastShot || 0,
        // Boss-specific
        shotPattern: e.shotPattern || 0,
        // Dasher-specific
        state: e.state || 'idle',
        dashDirection: e.dashDirection || { x: 0, y: 0 },
        dashSpeed: 15,
        windupDuration: 600,
        dashDuration: 400,
        postDashCooldown: 800,
        dashCooldown: 1500,
        windupTime: e.windupTime || 0,
        dashStartTime: e.dashStartTime || 0,
        lastDash: e.lastDash || 0,
        // Necromancer-specific
        lastSummon: e.lastSummon || Date.now(),
        summonCooldown: 5000,
        minions: [],
        healPerKill: 30 + (game.player?.level || 1) * 30,
        // Summoned-specific
        actualType: e.actualType,
        master: null // Will be set up by necromancer logic if needed
    }));
}

// Send enemy updates (host only)
function sendEnemyUpdate() {
    if (!multiplayer.enabled || !multiplayer.isHost || !multiplayer.channel) return;

    multiplayer.channel.send({
        type: 'broadcast',
        event: 'enemies_sync',
        payload: {
            gridX: game.gridX,
            gridY: game.gridY,
            enemies: game.enemies.map(e => ({
                x: e.x,
                y: e.y,
                health: e.health,
                maxHealth: e.maxHealth,
                type: e.type,
                size: e.size,
                color: e.color,
                speed: e.speed,
                wanderAngle: e.wanderAngle,
                wanderTimer: e.wanderTimer,
                lastShot: e.lastShot,
                // Boss-specific
                shotPattern: e.shotPattern,
                // Dasher-specific
                state: e.state,
                dashDirection: e.dashDirection,
                windupTime: e.windupTime,
                dashStartTime: e.dashStartTime,
                lastDash: e.lastDash,
                // Necromancer-specific
                lastSummon: e.lastSummon,
                // Summoned-specific
                actualType: e.actualType,
                master: e.master ? { id: 'placeholder' } : null // Just a marker, actual reference is rebuilt
            }))
        }
    });
}

// Add chat message
function addChatMessage(playerName, message) {
    const chatBox = document.getElementById('chatMessages');
    if (!chatBox) return;
    
    const messageEl = document.createElement('div');
    messageEl.className = 'chat-message';
    messageEl.innerHTML = `<strong>${playerName}:</strong> ${message}`;
    chatBox.appendChild(messageEl);
    chatBox.scrollTop = chatBox.scrollHeight;
}

// Send chat message
function sendChatMessage() {
    const input = document.getElementById('chatInput');
    const message = input.value.trim();

    if (message && multiplayer.enabled && multiplayer.channel) {
        multiplayer.channel.send({
            type: 'broadcast',
            event: 'chat_message',
            payload: {
                playerId: multiplayer.playerId,
                playerName: multiplayer.playerName,
                message: message
            }
        });

        addChatMessage(multiplayer.playerName, message);
        input.value = '';
    }
}

// Leave multiplayer game
async function leaveMultiplayer() {
    if (multiplayer.channel) {
        multiplayer.channel.send({
            type: 'broadcast',
            event: 'player_left',
            payload: { playerId: multiplayer.playerId }
        });
        multiplayer.channel.unsubscribe();
    }

    // Remove from database
    if (multiplayer.roomId) {
        const supabase = await initSupabase();
        await supabase
            .from('room_players')
            .delete()
            .eq('room_id', multiplayer.roomId)
            .eq('player_id', multiplayer.playerId);
        
        // If host leaves, delete the room
        if (multiplayer.isHost) {
            await supabase
                .from('game_rooms')
                .delete()
                .eq('id', multiplayer.roomId);
        }
    }

    multiplayer.enabled = false;
    multiplayer.roomCode = null;
    multiplayer.playerId = null;
    multiplayer.isHost = false;
    multiplayer.players.clear();
    multiplayer.channel = null;
    multiplayer.roomId = null;

    document.getElementById('multiplayerLobby').style.display = 'none';
    document.getElementById('multiplayerUI').style.display = 'none';
    document.getElementById('mainMenu').style.display = 'flex';
    showMainMenu();
}

// Send spawn indicators (host only)
function sendSpawnIndicators() {
    if (!multiplayer.enabled || !multiplayer.isHost || !multiplayer.channel) return;

    multiplayer.channel.send({
        type: 'broadcast',
        event: 'spawn_indicators',
        payload: {
            gridX: game.gridX,
            gridY: game.gridY,
            indicators: game.enemySpawnIndicators.map(ind => ({
                x: ind.x,
                y: ind.y,
                type: ind.type,
                spawnTime: ind.spawnTime,
                radius: ind.radius,
                isBoss: ind.isBoss
            }))
        }
    });
}

// Send room change event
function sendRoomChange(gridX, gridY) {
    if (!multiplayer.enabled || !multiplayer.channel) return;

    const room = game.rooms[gridY] && game.rooms[gridY][gridX];
    multiplayer.channel.send({
        type: 'broadcast',
        event: 'room_changed',
        payload: {
            playerId: multiplayer.playerId,
            gridX: gridX,
            gridY: gridY,
            roomState: room ? {
                visited: room.visited,
                cleared: room.cleared
            } : null,
            visitedRooms: Array.from(game.visitedRooms) // Share all visited rooms
        }
    });
}

// Send room cleared event
function sendRoomCleared(gridX, gridY) {
    if (!multiplayer.enabled || !multiplayer.channel) return;

    multiplayer.channel.send({
        type: 'broadcast',
        event: 'room_cleared',
        payload: {
            gridX: gridX,
            gridY: gridY
        }
    });
}

// Handle other player changing rooms
function handleOtherPlayerRoomChange(data) {
    console.log(`Player ${data.playerId} moved to room (${data.gridX}, ${data.gridY})`);
    // Update other player's room position if tracking
    const player = multiplayer.players.get(data.playerId);
    if (player) {
        player.gridX = data.gridX;
        player.gridY = data.gridY;
    }
}

// Send spawn indicators (host only)
function sendSpawnIndicators() {
    if (!multiplayer.enabled || !multiplayer.isHost || !multiplayer.channel) return;

    multiplayer.channel.send({
        type: 'broadcast',
        event: 'spawn_indicators',
        payload: {
            indicators: game.enemySpawnIndicators.map(ind => ({
                x: ind.x,
                y: ind.y,
                type: ind.type,
                spawnTime: ind.spawnTime,
                radius: ind.radius,
                isBoss: ind.isBoss
            }))
        }
    });
}

// Join room with code from input
function joinRoomWithCode() {
    const roomCode = document.getElementById('roomCodeInput').value.trim();
    if (roomCode) {
        joinMultiplayerRoom(roomCode);
    }
}

console.log('✅ Multiplayer.js loaded - Using Supabase Realtime (FIXED: self-receive enabled)');