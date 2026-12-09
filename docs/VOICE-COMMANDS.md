# Voice command reference

Join the adventure's Discord voice channel and run `/pokemon join` once after the adventure starts. Say each command on its own. `/pokemon commands` lists examples.

| Say | GBA input or action |
| --- | --- |
| Up, Down, Left, Right | One directional tap |
| Move left | One tap |
| Walk down | A slightly longer directional press |
| Right three times | Three discrete taps with release between them |
| Alpha or Confirm | A |
| Bravo or Cancel | B |
| Lima or Left Shoulder | L |
| Romeo or Right Shoulder | R |
| Start or Open Menu | Start |
| Select | Select |
| Hold right ten | Hold Right for ten seconds |
| Hold Alpha eight | Tap A repeatedly for eight seconds |
| Run right | Hold B and Right together for half a second |
| Stop | Release the active input and discard pending commands |
| Save the game | Write an emulator recovery checkpoint |

All buttons support single taps and sequences of up to five taps. Hold commands take a duration in seconds, up to ten seconds. For A, a hold command taps the button repeatedly for that duration. The preview console also accepts `hold A - 8`. Short directional taps are intended for menu navigation and modest movement. Pokémon movement and dialogue timing vary by context, so use the live display to check the result. **Stop** ends a hold or a series of taps as soon as the bot recognizes it.

If a single letter is missed, use Alpha, Bravo, Lima or Romeo. Players can opt out with `/pokemon leave`. Leaving the voice channel also ends their opt-in.

| Mode | What happens |
| --- | --- |
| Anarchy | The bot accepts bounded inputs from authorized speakers and executes them one at a time. |
| Democracy | One vote per opted-in speaker per window. The leading input executes. A tie goes to the input whose first valid vote arrived first. |
| Single | The designated player controls the game. An administrator assigns them with `/pokemon controller`. |
| Turn | A round robin rotates through opted-in players currently in voice. An administrator sets the turn length in `.env`. |

Save and Stop operate as session actions for eligible players. In democracy they take effect without waiting for a vote. The game's **Save** entry still works through the regular Start/A/B/directional commands. Reset, overwrite, restore, and game switching are outside the spoken command grammar. Spoken semantic requests such as “use Thunderbolt” are reserved for a game-state-aware extension.
