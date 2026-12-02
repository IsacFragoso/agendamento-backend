import { SchedulesService } from '../../src/modules/schedules/schedules.service';

const createAvailabilityService = (
  schedule: Array<{ hora_inicio: string; hora_fim: string }>,
  duration: number,
  bookings: Array<{ data_hora_inicio: Date; data_hora_fim: Date }> = [],
) => {
  const bookingQuery = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(bookings),
  };
  const horariosRepository = { find: jest.fn().mockResolvedValue(schedule) };
  const service = new SchedulesService(
    {} as any,
    horariosRepository as any,
    { findOne: jest.fn().mockResolvedValue({ duracao_padrao: duration }) } as any,
    { createQueryBuilder: jest.fn().mockReturnValue(bookingQuery) } as any,
  );

  return { service, horariosRepository, bookingQuery };
};

describe('SchedulesService', () => {
  it('returns an existing identical interval instead of inserting a duplicate', async () => {
    const existing = { id_horario: 5, dia_semana: 2, hora_inicio: '08:00', hora_fim: '12:00' };
    const horariosRepository = {
      findOne: jest.fn().mockResolvedValue(existing),
      find: jest.fn().mockResolvedValue([existing]),
      create: jest.fn((value) => value),
      save: jest.fn().mockImplementation(async (value) => value),
      remove: jest.fn(),
    };
    const service = new SchedulesService(
      { findOne: jest.fn().mockResolvedValue({ id_usuario: 7 }) } as any,
      horariosRepository as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.update(
        7,
        {
          dia_semana: 2,
          horario_inicio: '08:00',
          horario_fim: '12:00',
        },
        7,
        'PRESTADOR',
      ),
    ).resolves.toEqual(existing);
    expect(horariosRepository.save).toHaveBeenCalledWith(existing);
  });

  it('builds slots in São Paulo time and flags taken ones', async () => {
    const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const bookingQuery = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          // 09:00-10:00 in São Paulo
          data_hora_inicio: new Date(`${date}T12:00:00.000Z`),
          data_hora_fim: new Date(`${date}T13:00:00.000Z`),
        },
      ]),
    };
    const service = new SchedulesService(
      {} as any,
      { find: jest.fn().mockResolvedValue([{ hora_inicio: '08:00', hora_fim: '11:00' }]) } as any,
      { findOne: jest.fn().mockResolvedValue({ duracao_padrao: 60 }) } as any,
      { createQueryBuilder: jest.fn().mockReturnValue(bookingQuery) } as any,
    );

    const slots = await service.getAvailableSlots(7, { servico_id: 2, data: date });

    expect(slots.map(({ hora, disponivel }) => [hora, disponivel])).toEqual([
      ['08:00', true],
      ['08:30', false],
      ['09:00', false],
      ['09:30', false],
      ['10:00', true],
    ]);
    expect(slots[0]).toEqual({
      hora: '08:00',
      inicio: `${date}T11:00:00.000Z`,
      fim: `${date}T12:00:00.000Z`,
      disponivel: true,
    });
    expect(bookingQuery.where).toHaveBeenCalledWith(
      '(agendamento.id_cliente = :userId OR agendamento.id_prestador = :userId)',
      { userId: 7 },
    );
  });

  it('marks a slot as unavailable when the provider is booked as a client', async () => {
    const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const booking = {
      id_cliente: 7,
      id_prestador: 12,
      data_hora_inicio: new Date(`${date}T12:00:00.000Z`),
      data_hora_fim: new Date(`${date}T13:00:00.000Z`),
    };
    const { service, bookingQuery } = createAvailabilityService(
      [{ hora_inicio: '08:00', hora_fim: '11:00' }],
      60,
    );
    bookingQuery.getMany.mockImplementation(async () => {
      const [condition, parameters] = bookingQuery.where.mock.calls[0];
      const userId = Object.values(parameters)[0];
      const matches =
        (condition.includes('agendamento.id_cliente =') && booking.id_cliente === userId) ||
        (condition.includes('agendamento.id_prestador =') && booking.id_prestador === userId);
      return matches ? [booking] : [];
    });

    const slots = await service.getAvailableSlots(7, { servico_id: 2, data: date });

    expect(slots.map(({ hora, disponivel }) => [hora, disponivel])).toEqual([
      ['08:00', true],
      ['08:30', false],
      ['09:00', false],
      ['09:30', false],
      ['10:00', true],
    ]);
  });

  it('starts generated slots on the fixed 30-minute grid and accepts each one', async () => {
    const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const { service } = createAvailabilityService(
      [{ hora_inicio: '08:15', hora_fim: '11:00' }],
      60,
    );

    const slots = await service.getAvailableSlots(7, { servico_id: 2, data: date });

    expect(slots.map(({ hora }) => hora)).toEqual(['08:30', '09:00', '09:30', '10:00']);
    await expect(
      Promise.all(
        slots.map(({ inicio, fim }) =>
          service.assertAppointmentInterval(7, new Date(inicio), new Date(fim), 60),
        ),
      ),
    ).resolves.toEqual([undefined, undefined, undefined, undefined]);
  });

  it('supports service durations that are not multiples of 30 minutes', async () => {
    const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const { service } = createAvailabilityService(
      [{ hora_inicio: '08:15', hora_fim: '10:00' }],
      45,
    );

    const slots = await service.getAvailableSlots(7, { servico_id: 2, data: date });

    expect(slots.map(({ hora }) => hora)).toEqual(['08:30', '09:00']);
    await expect(
      Promise.all(
        slots.map(({ inicio, fim }) =>
          service.assertAppointmentInterval(7, new Date(inicio), new Date(fim), 45),
        ),
      ),
    ).resolves.toEqual([undefined, undefined]);
  });

  it('rejects appointment starts outside the fixed grid', async () => {
    const { service } = createAvailabilityService(
      [{ hora_inicio: '08:15', hora_fim: '11:00' }],
      60,
    );

    await expect(
      service.assertAppointmentInterval(
        7,
        new Date('2030-01-07T11:15:00.000Z'),
        new Date('2030-01-07T12:15:00.000Z'),
        60,
      ),
    ).rejects.toThrow('Prestador não atende nesse horário');
  });

  it('rejects appointments that extend beyond the configured availability', async () => {
    const { service } = createAvailabilityService(
      [{ hora_inicio: '08:15', hora_fim: '11:00' }],
      60,
    );

    await expect(
      service.assertAppointmentInterval(
        7,
        new Date('2030-01-07T13:30:00.000Z'),
        new Date('2030-01-07T14:30:00.000Z'),
        60,
      ),
    ).rejects.toThrow('Prestador não atende nesse horário');
  });

  it('returns no slots when availability is shorter than the service duration', async () => {
    const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const { service } = createAvailabilityService(
      [{ hora_inicio: '08:15', hora_fim: '09:29' }],
      60,
    );

    await expect(service.getAvailableSlots(7, { servico_id: 2, data: date })).resolves.toEqual([]);
  });

  it('allows provider availability to start outside the appointment grid', async () => {
    const horariosRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((value) => value),
      save: jest.fn().mockImplementation(async (value) => value),
    };
    const service = new SchedulesService(
      { findOne: jest.fn().mockResolvedValue({ id_usuario: 7 }) } as any,
      horariosRepository as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.update(
        7,
        { dia_semana: 1, horario_inicio: '08:15', horario_fim: '11:00' },
        7,
        'PRESTADOR',
      ),
    ).resolves.toMatchObject({ hora_inicio: '08:15', hora_fim: '11:00' });
  });

  it('rejects an appointment whose start time is in the past', async () => {
    const horarioRepository = { find: jest.fn() };
    const service = new SchedulesService({} as any, horarioRepository as any, {} as any, {} as any);

    await expect(
      service.assertAppointmentInterval(
        7,
        new Date('2020-01-06T12:00:00.000Z'),
        new Date('2020-01-06T13:00:00.000Z'),
        60,
      ),
    ).rejects.toThrow('O agendamento deve começar em uma data futura');
    expect(horarioRepository.find).not.toHaveBeenCalled();
  });

  it('requires the requested interval to match the service duration and provider schedule', async () => {
    const horarioRepository = {
      find: jest.fn().mockResolvedValue([{ hora_inicio: '08:00', hora_fim: '11:00' }]),
    };
    const service = new SchedulesService({} as any, horarioRepository as any, {} as any, {} as any);
    const start = new Date('2030-01-07T12:00:00.000Z');

    await expect(
      service.assertAppointmentInterval(7, start, new Date('2030-01-07T13:30:00.000Z'), 60),
    ).rejects.toThrow('A duração do agendamento deve corresponder à duração do serviço');
    await expect(
      service.assertAppointmentInterval(
        7,
        new Date('2030-01-07T14:00:00.000Z'),
        new Date('2030-01-07T15:00:00.000Z'),
        60,
      ),
    ).rejects.toThrow('Prestador não atende nesse horário');
    await expect(
      service.assertAppointmentInterval(7, start, new Date('2030-01-07T13:00:00.000Z'), 60),
    ).resolves.toBeUndefined();
    expect(horarioRepository.find).toHaveBeenCalledWith({
      where: { id_prestador: 7, dia_semana: 1 },
    });
  });

  it('rejects appointment starts that are not on the provider 30-minute grid', async () => {
    const horarioRepository = {
      find: jest.fn().mockResolvedValue([{ hora_inicio: '08:00', hora_fim: '11:00' }]),
    };
    const service = new SchedulesService({} as any, horarioRepository as any, {} as any, {} as any);

    await expect(
      service.assertAppointmentInterval(
        7,
        new Date('2030-01-07T12:15:00.000Z'),
        new Date('2030-01-07T13:15:00.000Z'),
        60,
      ),
    ).rejects.toThrow('Prestador não atende nesse horário');
  });
});
