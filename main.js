
import Phaser from 'phaser';

class SpaceGame extends Phaser.Scene {

    constructor() {
        super('SpaceGame');
    }

    create() {

        // Remove old score form when the game restarts
        const oldForm = document.getElementById('scoreForm');

        if (oldForm) {
            oldForm.remove();
        }

        // Game variables
        this.isGameOver = false;
        this.asteroids = [];
        this.speed = 300;

        this.survivalTime = 0;
        this.score = 0;

        // Background stars
        for (let i = 0; i < 100; i++) {

            const x = Phaser.Math.Between(0, 800);
            const y = Phaser.Math.Between(0, 600);

            this.add.circle(
                x,
                y,
                Phaser.Math.Between(1, 2),
                0xffffff
            );
        }

        // Spaceship
        this.ship = this.add.triangle(
            400, 500,
            0, 40,
            20, 0,
            40, 40,
            0x00e5ff
        );

        this.ship.setStrokeStyle(2, 0xffffff);

        // Keyboard controls
        this.cursors = this.input.keyboard.createCursorKeys();

        // Score HUD
        this.scoreText = this.add.text(
            20,
            20,
            'SCORE: 0',
            {
                fontSize: '22px',
                color: '#00ffff',
                fontStyle: 'bold'
            }
        );

        // Timer HUD
        this.timerText = this.add.text(
            650,
            20,
            'TIME: 0s',
            {
                fontSize: '22px',
                color: '#ffffff',
                fontStyle: 'bold'
            }
        );

        // Asteroid spawning
        this.asteroidTimer = this.time.addEvent({
            delay: 900,
            callback: this.spawnAsteroid,
            callbackScope: this,
            loop: true
        });

    }

    // Spawn asteroids
    spawnAsteroid() {

        if (this.isGameOver) return;

        const x = Phaser.Math.Between(30, 770);
        const radius = Phaser.Math.Between(12, 25);

        const asteroid = this.add.circle(
            x,
            -30,
            radius,
            0x94a3b8
        );

        asteroid.setStrokeStyle(2, 0xffffff);

        // Increase difficulty over time
        const difficulty = Math.floor(this.survivalTime / 10);

        asteroid.fallSpeed =
            Phaser.Math.Between(150, 300) + (difficulty * 30);

        this.asteroids.push(asteroid);

    }

    update(time, delta) {

        if (this.isGameOver) return;

        // Calculate survival time
        this.survivalTime += delta / 1000;

        // Calculate score
        this.score = Math.floor(this.survivalTime) * 10;

        // Update score
        this.scoreText.setText(
            'SCORE: ' + this.score
        );

        // Update timer
        this.timerText.setText(
            'TIME: ' + Math.floor(this.survivalTime) + 's'
        );

        // Spaceship movement
        const movement = this.speed * (delta / 1000);

        if (this.cursors.left.isDown) {
            this.ship.x -= movement;
        }

        if (this.cursors.right.isDown) {
            this.ship.x += movement;
        }

        if (this.cursors.up.isDown) {
            this.ship.y -= movement;
        }

        if (this.cursors.down.isDown) {
            this.ship.y += movement;
        }

        // Keep spaceship inside game screen
        this.ship.x = Phaser.Math.Clamp(
            this.ship.x, 20, 780
        );

        this.ship.y = Phaser.Math.Clamp(
            this.ship.y, 20, 580
        );

        // Move asteroids and check collision
        for (let i = this.asteroids.length - 1; i >= 0; i--) {

            const asteroid = this.asteroids[i];

            asteroid.y += asteroid.fallSpeed * (delta / 1000);

            const distance = Phaser.Math.Distance.Between(
                this.ship.x,
                this.ship.y,
                asteroid.x,
                asteroid.y
            );

            // Collision detection
            if (distance < asteroid.radius + 20) {

                this.gameOver();

                return;
            }

            // Remove off-screen asteroids
            if (asteroid.y > 630) {

                asteroid.destroy();

                this.asteroids.splice(i, 1);

            }

        }

    }

    // Game Over
    gameOver() {

        if (this.isGameOver) return;

        this.isGameOver = true;

        // Stop asteroid spawning
        this.asteroidTimer.remove();

        // Dark overlay
        this.add.rectangle(
            400,
            300,
            800,
            600,
            0x000000,
            0.80
        );

        // Game Over title
        this.add.text(
            400,
            140,
            'GAME OVER',
            {
                fontSize: '48px',
                color: '#ff3333',
                fontStyle: 'bold'
            }
        ).setOrigin(0.5);

        // Final score
        this.add.text(
            400,
            220,
            'FINAL SCORE: ' + this.score,
            {
                fontSize: '28px',
                color: '#00ffff',
                fontStyle: 'bold'
            }
        ).setOrigin(0.5);

        // Survival time
        this.add.text(
            400,
            265,
            'SURVIVAL TIME: ' +
            Math.floor(this.survivalTime) + ' seconds',
            {
                fontSize: '20px',
                color: '#ffffff'
            }
        ).setOrigin(0.5);

        // Player name and submit form
        this.createScoreForm();

        // Restart button
        const restartButton = this.add.text(
            400,
            550,
            'RESTART GAME',
            {
                fontSize: '22px',
                color: '#00ffff',
                backgroundColor: '#164e63',
                padding: {
                    x: 20,
                    y: 12
                }
            }
        ).setOrigin(0.5);

        restartButton.setInteractive({
            useHandCursor: true
        });

        restartButton.on('pointerdown', () => {

            // Remove score form before restarting
            const form = document.getElementById('scoreForm');

            if (form) {
                form.remove();
            }

            // Restart Phaser scene
            this.scene.restart();

        });

    }

    // Create Player Name Form
    createScoreForm() {

        const gameContainer = document.getElementById('game');

        // Prevent duplicate forms
        const oldForm = document.getElementById('scoreForm');

        if (oldForm) {
            oldForm.remove();
        }

        const form = document.createElement('form');

        form.id = 'scoreForm';

        form.style.position = 'absolute';
        form.style.left = '50%';
        form.style.top = '68%';
        form.style.transform = 'translate(-50%, -50%)';
        form.style.width = '280px';
        form.style.padding = '15px';
        form.style.boxSizing = 'border-box';
        form.style.background = '#0f172a';
        form.style.border = '1px solid #00e5ff';
        form.style.borderRadius = '10px';
        form.style.textAlign = 'center';
        form.style.zIndex = '10';

        // Form title
        const title = document.createElement('div');

        title.textContent = 'ENTER YOUR NAME';
        title.style.color = '#00ffff';
        title.style.fontSize = '16px';
        title.style.fontWeight = 'bold';
        title.style.marginBottom = '10px';

        // Player name input
        const nameInput = document.createElement('input');

        nameInput.type = 'text';
        nameInput.placeholder = 'Your Player Name';
        nameInput.maxLength = 30;
        nameInput.required = true;

        nameInput.style.width = '100%';
        nameInput.style.padding = '10px';
        nameInput.style.boxSizing = 'border-box';
        nameInput.style.background = '#1e293b';
        nameInput.style.color = '#ffffff';
        nameInput.style.border = '1px solid #64748b';
        nameInput.style.borderRadius = '5px';
        nameInput.style.marginBottom = '10px';

        // Submit button
        const submitButton = document.createElement('button');

        submitButton.type = 'submit';
        submitButton.textContent = 'SUBMIT SCORE';

        submitButton.style.width = '100%';
        submitButton.style.padding = '10px';
        submitButton.style.background = '#0891b2';
        submitButton.style.color = '#ffffff';
        submitButton.style.border = 'none';
        submitButton.style.borderRadius = '5px';
        submitButton.style.cursor = 'pointer';
        submitButton.style.fontWeight = 'bold';

        // Status message
        const statusText = document.createElement('p');

        statusText.style.color = '#ffffff';
        statusText.style.fontSize = '13px';
        statusText.style.marginBottom = '0';

        // Add elements to form
        form.appendChild(title);
        form.appendChild(nameInput);
        form.appendChild(submitButton);
        form.appendChild(statusText);

        // Add form to game container
        gameContainer.style.position = 'relative';
        gameContainer.appendChild(form);

        // Submit score to backend
        form.addEventListener('submit', async (event) => {

            event.preventDefault();

            const playerName = nameInput.value.trim();

            if (!playerName) {

                statusText.textContent = 'Please enter your name!';
                statusText.style.color = '#ff5555';

                return;
            }

            submitButton.disabled = true;
            submitButton.textContent = 'SAVING...';

            statusText.textContent = 'Saving your score...';

            try {

                const response = await fetch(
                    'http://localhost:3000/scores',
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            player_name: playerName,
                            score: this.score,
                            survival_time: Math.floor(this.survivalTime)
                        })
                    }
                );

                const result = await response.json();

                if (!response.ok || !result.success) {

                    throw new Error(
                        result.message || 'Could not save score'
                    );

                }

                statusText.textContent = 'Score saved successfully!';
                statusText.style.color = '#22c55e';

                submitButton.textContent = 'SAVED';

            } catch (error) {

                console.error('Submit Score Error:', error);

                statusText.textContent =
                    'Failed to save score. Please try again.';

                statusText.style.color = '#ff5555';

                submitButton.disabled = false;
                submitButton.textContent = 'SUBMIT SCORE';

            }

        });

    }

}

// Phaser configuration
const config = {

    type: Phaser.AUTO,

    width: 800,
    height: 600,

    parent: 'game',

    backgroundColor: '#020617',

    scene: SpaceGame

};

// Start game
new Phaser.Game(config);
