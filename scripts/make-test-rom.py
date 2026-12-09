"""Build an original GBA test cartridge. Optional dependency: keystone-engine==0.9.2."""
import argparse
import struct
from pathlib import Path

from keystone import KS_ARCH_ARM, KS_MODE_ARM, Ks

# Display the most recent physical key mask as a colour, mirror the mask and
# press counter to SRAM, and generate a quiet PSG tone for audio tests.
PROGRAM = """
    ldr r0, =0x04000000
    ldr r8, =0x05000000
    ldr r9, =0x0e000000
    ldr r11, =0x04000130
    ldr r3, =0x03ff
    ldr r1, =0x0404
    strh r1, [r0]
    mov r1, #0x80
    strh r1, [r0, #0x84]
    ldr r1, =0x1133
    strh r1, [r0, #0x80]
    mov r1, #1
    strh r1, [r0, #0x82]
    ldr r1, =0x6080
    strh r1, [r0, #0x62]
    ldr r1, =0x8600
    strh r1, [r0, #0x64]
    mov r4, #0
{setup}
loop:
    ldrh r1, [r11]
    and r1, r1, r3
    eor r1, r1, r3
    cmp r1, r4
    beq display
    mov r4, r1
    cmp r1, #0
    beq display
{store}
display:
    ldrb r6, [r9]
    ldrb r7, [r9, #1]
    orr r6, r6, r7, lsl #8
    strh r6, [r8]
    b loop
{routines}
"""

SRAM_STORE = """
    strb r1, [r9]
    mov r5, r1, lsr #8
    strb r5, [r9, #1]
    ldrb r5, [r9, #2]
    add r5, r5, #1
    strb r5, [r9, #2]
"""

FLASH_SETUP = """
    ldr r10, =0x0e002aaa
    ldr r12, =0x0e005555
    mov r7, #0xb0
    bl flash_command
    mov r2, #1
    strb r2, [r9]
    bl flash_command
    mov r2, #0
    strb r2, [r9]
"""

FLASH_STORE = """
    ldrb r5, [r9, #2]
    add r5, r5, #1
    mov r7, #0x80
    bl flash_command
    mov r2, #0xaa
    strb r2, [r12]
    mov r2, #0x55
    strb r2, [r10]
    mov r2, #0x30
    strb r2, [r9]
erase_wait:
    ldrb r2, [r9]
    cmp r2, #0xff
    bne erase_wait
    mov r7, #0xa0
    bl flash_command
    strb r1, [r9]
    bl flash_command
    mov r6, r1, lsr #8
    strb r6, [r9, #1]
    bl flash_command
    strb r5, [r9, #2]
"""

FLASH_COMMAND = """
flash_command:
    mov r2, #0xaa
    strb r2, [r12]
    mov r2, #0x55
    strb r2, [r10]
    strb r7, [r12]
    bx lr
"""


def make_rom(flash=False):
    header = bytearray(0xC0)
    struct.pack_into("<I", header, 0, 0xEA00002E)
    header[0xA0:0xAC] = b"VOICE TEST  "
    header[0xAC:0xB2] = b"VTST00"
    header[0xB2] = 0x96
    header[0xBD] = (-sum(header[0xA0:0xBD]) - 0x19) & 255
    assembly = PROGRAM.format(
        setup=FLASH_SETUP if flash else "",
        store=FLASH_STORE if flash else SRAM_STORE,
        routines=FLASH_COMMAND if flash else "",
    )
    program, _ = Ks(KS_ARCH_ARM, KS_MODE_ARM).asm(assembly)
    signature = b"FLASH1M_V103\0" if flash else b"SRAM_V113\0"
    return (header + bytes(program) + signature).ljust(4096, b"\xff")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--flash", action="store_true", help="Emulate a 128 KiB flash save chip")
    args = parser.parse_args()
    args.output.write_bytes(make_rom(args.flash))
